#!/usr/bin/env python3
"""三角机构 - HTTP + WebSocket 统一端口服务器"""

import asyncio
import json
import random
import string
import mimetypes
import os
import sys
import signal
import socket
import sqlite3
import hashlib
import secrets

import websockets
from websockets.server import ServerConnection

# ===== 配置 =====
HOST = "0.0.0.0"
PORT = int(os.environ.get("PORT", 8080))  # HTTP 和 WebSocket 同一个端口
STATIC_DIR = os.path.dirname(os.path.abspath(__file__))

# ===== 获取本机IP =====
def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"

LOCAL_IP = get_local_ip()

# ===== 房间管理 =====
rooms: dict = {}

class Room:
    def __init__(self, code: str, gm: ServerConnection):
        self.code = code
        self.gm = gm
        self.players: dict[str, ServerConnection] = {}
        self.player_chars: dict[str, dict] = {}
        self.player_usernames: dict[str, str] = {}  # player_name -> auth_username
        self.player_overload: dict[str, int] = {}
        self.player_rewards: dict[str, int] = {}
        self.player_penalties: dict[str, int] = {}
        self.chaos = 0
        self.history = []

    def broadcast(self, message: dict, exclude=None):
        data = json.dumps(message)
        targets = [self.gm] + list(self.players.values())
        for ws in targets:
            if ws != exclude:
                asyncio.create_task(self._send(ws, data))

    async def _send(self, ws, data: str):
        try:
            if ws:
                await ws.send(data)
        except websockets.ConnectionClosed:
            pass
        except Exception as e:
            print(f"[错误] 发送消息失败: {e}")

    def send_gm(self, message: dict):
        """给GM发消息"""
        if self.gm:
            data = json.dumps(message)
            asyncio.create_task(self._send(self.gm, data))

    def send_player(self, name: str, message: dict):
        """给指定玩家发消息"""
        ws = self.players.get(name)
        if ws:
            data = json.dumps(message)
            asyncio.create_task(self._send(ws, data))

    def player_list(self):
        return list(self.players.keys())

    def player_list_with_chars(self):
        """返回玩家列表及角色信息"""
        return {name: self.players[name] for name in self.players}

    def get_player_chars(self):
        """获取所有玩家的角色数据"""
        chars = {}
        if hasattr(self, '_player_chars'):
            chars = self._player_chars
        return chars

    def to_state(self):
        return {"chaos": self.chaos, "playerOverload": dict(self.player_overload), "playerRewards": dict(self.player_rewards), "playerPenalties": dict(self.player_penalties)}


def generate_room_code() -> str:
    while True:
        code = ''.join(random.choices(string.ascii_uppercase, k=4))
        if code not in rooms:
            return code


# ===== 数据库 =====
# Zeabur 部署时可通过 DATA_DIR 环境变量指定持久化目录
DATA_DIR = os.environ.get("DATA_DIR", STATIC_DIR)
os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "triagency.db")

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS characters (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            anomaly TEXT,
            reality TEXT,
            competency TEXT,
            qa TEXT DEFAULT '{}',
            qa_total INTEGER DEFAULT 0,
            answers TEXT DEFAULT '[]',
            relationships TEXT DEFAULT '[]',
            overload INTEGER DEFAULT 0,
            reward INTEGER DEFAULT 0,
            penalty INTEGER DEFAULT 0,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS friends (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            friend_id INTEGER NOT NULL,
            status TEXT DEFAULT 'pending',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (friend_id) REFERENCES users(id),
            UNIQUE(user_id, friend_id)
        );
    """)
    try:
        conn.execute("ALTER TABLE friends ADD COLUMN status TEXT DEFAULT 'pending'")
    except:
        pass
    # 兼容旧表：尝试加列
    try:
        conn.execute("ALTER TABLE characters ADD COLUMN overload INTEGER DEFAULT 0")
    except:
        pass
    try:
        conn.execute("ALTER TABLE characters ADD COLUMN reward INTEGER DEFAULT 0")
    except:
        pass
    try:
        conn.execute("ALTER TABLE characters ADD COLUMN penalty INTEGER DEFAULT 0")
    except:
        pass
    try:
        conn.execute("ALTER TABLE characters ADD COLUMN relationships TEXT DEFAULT '[]'")
    except:
        pass
    conn.commit()
    conn.close()
    print("[数据库] 初始化完成:", DB_PATH)

def hash_password(password: str) -> str:
    salt = secrets.token_hex(8)
    h = hashlib.sha256((salt + password).encode()).hexdigest()
    return f"{salt}${h}"

def check_password(password: str, password_hash: str) -> bool:
    try:
        salt, h = password_hash.split("$", 1)
        return hashlib.sha256((salt + password).encode()).hexdigest() == h
    except:
        return False

# 初始化数据库
init_db()

# ===== 骰子逻辑 =====
def roll_dice():
    results = [random.randint(1, 4) for _ in range(6)]
    three_count = results.count(3)
    is_triscendence = three_count == 3
    chaos = 0 if is_triscendence else (6 - three_count)
    return {
        "results": results,
        "threeCount": three_count,
        "chaos": chaos,
        "effectiveChaos": chaos,
        "success": three_count >= 1,
        "failure": three_count == 0,
        "isTriscendence": is_triscendence,
    }


# ===== 在线用户追踪 =====
connected = set()
connected_users: dict[str, ServerConnection] = {}  # username -> ws

def get_friends_data(username: str) -> list:
    """获取用户的好友列表"""
    try:
        conn = get_db()
        cur = conn.execute("SELECT id FROM users WHERE username=?", (username,))
        user = cur.fetchone()
        if not user:
            return []
        user_id = user["id"]
        # 我发给别人的请求 + 别人发给我的请求（已接受的）
        rows = conn.execute("""
            SELECT u.username as uname, f.status, f.id as fid,
                   CASE WHEN f.user_id=? THEN 'sent' ELSE 'received' END as direction
            FROM friends f JOIN users u ON
                (CASE WHEN f.user_id=? THEN f.friend_id ELSE f.user_id END) = u.id
            WHERE (f.user_id=? OR f.friend_id=?) AND f.status IN ('pending','accepted')
        """, (user_id, user_id, user_id, user_id)).fetchall()
        result = []
        seen = set()
        for r in rows:
            if r["uname"] in seen:
                continue
            seen.add(r["uname"])
            is_online = r["uname"] in connected_users
            result.append({
                "username": r["uname"],
                "status": r["status"],
                "direction": r["direction"],
                "online": is_online,
            })
        conn.close()
        return result
    except:
        return []

# ===== WebSocket 处理（升级到 HTTP） =====

async def handle_ws(ws: ServerConnection):
    connected.add(ws)
    room = None
    role = None
    player_name = None
    auth_username = None  # 登录后设置

    try:
        async for raw in ws:
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await ws.send(json.dumps({"type": "error", "message": "无效消息"}))
                continue

            msg_type = msg.get("type")

            # ===== 注册/登录 =====
            if msg_type == "register":
                username = msg.get("username", "").strip()
                password = msg.get("password", "").strip()
                if not username or not password:
                    await ws.send(json.dumps({"type": "register_result", "success": False, "message": "用户名和密码不能为空"}))
                    continue
                if len(username) < 2 or len(username) > 16:
                    await ws.send(json.dumps({"type": "register_result", "success": False, "message": "用户名需2-16个字符"}))
                    continue
                if len(password) < 4:
                    await ws.send(json.dumps({"type": "register_result", "success": False, "message": "密码至少4位"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username = ?", (username,))
                    if cur.fetchone():
                        conn.close()
                        await ws.send(json.dumps({"type": "register_result", "success": False, "message": "用户名已被注册"}))
                        continue
                    conn.execute("INSERT INTO users (username, password_hash) VALUES (?, ?)",
                                 (username, hash_password(password)))
                    conn.commit()
                    conn.close()
                    print(f"[注册] 新用户: {username}")
                    await ws.send(json.dumps({"type": "register_result", "success": True, "message": "注册成功！"}))
                except Exception as e:
                    print(f"[错误] 注册失败: {e}")
                    await ws.send(json.dumps({"type": "register_result", "success": False, "message": "注册失败，请稍后重试"}))

            elif msg_type == "login":
                username = msg.get("username", "").strip()
                password = msg.get("password", "").strip()
                if not username or not password:
                    await ws.send(json.dumps({"type": "login_result", "success": False, "message": "请输入用户名和密码"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id, password_hash FROM users WHERE username = ?", (username,))
                    row = cur.fetchone()
                    if not row or not check_password(password, row["password_hash"]):
                        conn.close()
                        await ws.send(json.dumps({"type": "login_result", "success": False, "message": "用户名或密码错误"}))
                        continue
                    user_id = row["id"]
                    # 加载角色
                    cur = conn.execute("SELECT id, anomaly, reality, competency, qa, qa_total, answers, relationships, overload, reward, penalty FROM characters WHERE user_id = ?", (user_id,))
                    chars = []
                    for c in cur.fetchall():
                        chars.append({
                            "id": c["id"],
                            "anomaly": c["anomaly"],
                            "reality": c["reality"],
                            "competency": c["competency"],
                            "qa": json.loads(c["qa"]) if c["qa"] else {},
                            "qaTotal": c["qa_total"],
                            "answers": json.loads(c["answers"]) if c["answers"] else [],
                            "relationships": json.loads(c["relationships"]) if c["relationships"] else [],
                            "overload": c["overload"] or 0,
                            "reward": c["reward"] or 0,
                            "penalty": c["penalty"] or 0,
                        })
                    conn.close()
                    print(f"[登录] {username} (ID={user_id}) 角色数={len(chars)}")
                    friends_data = get_friends_data(username)
                    auth_username = username
                    connected_users[username] = ws
                    await ws.send(json.dumps({
                        "type": "login_result",
                        "success": True,
                        "message": "登录成功！",
                        "username": username,
                        "userId": user_id,
                        "characters": chars,
                        "friends": friends_data,
                    }))
                    # 通知好友上线
                    for u in list(connected_users.keys()):
                        if u != username:
                            fd = get_friends_data(u)
                            try:
                                await connected_users[u].send(json.dumps({"type": "friend_list_updated", "friends": fd}))
                            except:
                                pass
                except Exception as e:
                    print(f"[错误] 登录失败: {e}")
                    await ws.send(json.dumps({"type": "login_result", "success": False, "message": "登录失败，请稍后重试"}))

            elif msg_type == "save_character":
                username = msg.get("username", "").strip()
                character = msg.get("character", {})
                if not username or not character:
                    await ws.send(json.dumps({"type": "save_character_result", "success": False, "message": "参数不完整"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username = ?", (username,))
                    row = cur.fetchone()
                    if not row:
                        conn.close()
                        await ws.send(json.dumps({"type": "save_character_result", "success": False, "message": "用户不存在"}))
                        continue
                    user_id = row["id"]
                    # 检查是否已有角色（一个账号只能一个）
                    cur = conn.execute("SELECT id FROM characters WHERE user_id = ?", (user_id,))
                    existing = cur.fetchone()
                    if existing:
                        await ws.send(json.dumps({"type": "save_character_result", "success": False, "message": "每个账号只能创建一个角色"}))
                        conn.close()
                        continue
                    # 创建角色
                    qa_json = json.dumps(character.get("qa", {}), ensure_ascii=False)
                    answers_json = json.dumps(character.get("answers", []), ensure_ascii=False)
                    rel_json = json.dumps(character.get("relationships", []), ensure_ascii=False)
                    qa_total = character.get("qaTotal", 0)
                    cur = conn.execute(
                        "INSERT INTO characters (user_id, anomaly, reality, competency, qa, qa_total, answers, relationships) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (user_id, character.get("anomaly"), character.get("reality"), character.get("competency"),
                         qa_json, qa_total, answers_json, rel_json)
                    )
                    char_id = cur.lastrowid
                    conn.commit()
                    conn.close()
                    print(f"[角色] {username} 创建角色 #{char_id}")
                    await ws.send(json.dumps({
                        "type": "save_character_result",
                        "success": True,
                        "message": "角色已创建",
                        "characterId": char_id,
                    }))
                except Exception as e:
                    print(f"[错误] 保存角色失败: {e}")
                    await ws.send(json.dumps({"type": "save_character_result", "success": False, "message": "保存失败，请稍后重试"}))

            elif msg_type == "update_character":
                username = msg.get("username", "").strip()
                character = msg.get("character", {})
                if not username or not character:
                    await ws.send(json.dumps({"type": "update_character_result", "success": False, "message": "参数不完整"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username = ?", (username,))
                    row = cur.fetchone()
                    if not row:
                        conn.close()
                        await ws.send(json.dumps({"type": "update_character_result", "success": False, "message": "用户不存在"}))
                        continue
                    user_id = row["id"]
                    char_id = character.get("id")
                    if not char_id:
                        conn.close()
                        await ws.send(json.dumps({"type": "update_character_result", "success": False, "message": "角色ID缺失"}))
                        continue
                    qa_json = json.dumps(character.get("qa", {}), ensure_ascii=False)
                    answers_json = json.dumps(character.get("answers", []), ensure_ascii=False)
                    qa_total = character.get("qaTotal", 0)
                    rel_json = json.dumps(character.get("relationships", []), ensure_ascii=False)
                    conn.execute(
                        "UPDATE characters SET anomaly=?, reality=?, competency=?, qa=?, qa_total=?, answers=?, relationships=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
                        (character.get("anomaly"), character.get("reality"), character.get("competency"),
                         qa_json, qa_total, answers_json, rel_json, char_id, user_id)
                    )
                    conn.commit()
                    conn.close()
                    print(f"[角色] {username} 更新角色 #{char_id}")
                    await ws.send(json.dumps({"type": "update_character_result", "success": True, "message": "角色已更新"}))
                except Exception as e:
                    print(f"[错误] 更新角色失败: {e}")
                    await ws.send(json.dumps({"type": "update_character_result", "success": False, "message": "更新失败"}))

            elif msg_type == "delete_character":
                username = msg.get("username", "").strip()
                char_id = msg.get("characterId")
                if not username or char_id is None:
                    await ws.send(json.dumps({"type": "delete_character_result", "success": False, "message": "参数不完整"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username = ?", (username,))
                    row = cur.fetchone()
                    if not row:
                        conn.close()
                        await ws.send(json.dumps({"type": "delete_character_result", "success": False, "message": "用户不存在"}))
                        continue
                    conn.execute("DELETE FROM characters WHERE id=? AND user_id=?", (char_id, row["id"]))
                    conn.commit()
                    conn.close()
                    print(f"[角色] {username} 删除角色 #{char_id}")
                    await ws.send(json.dumps({"type": "delete_character_result", "success": True, "message": "角色已删除"}))
                except Exception as e:
                    print(f"[错误] 删除角色失败: {e}")
                    await ws.send(json.dumps({"type": "delete_character_result", "success": False, "message": "删除失败"}))

            # ===== 好友系统 =====
            elif msg_type == "friend_search":
                query = msg.get("query", "").strip()
                if len(query) < 1:
                    await ws.send(json.dumps({"type": "friend_search_result", "success": True, "users": []}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT username FROM users WHERE username LIKE ? LIMIT 20", (f"%{query}%",))
                    users = [{"username": r["username"]} for r in cur.fetchall()]
                    conn.close()
                    await ws.send(json.dumps({"type": "friend_search_result", "success": True, "users": users}))
                except Exception as e:
                    print(f"[错误] 搜索用户失败: {e}")
                    await ws.send(json.dumps({"type": "friend_search_result", "success": False, "message": "搜索失败"}))

            elif msg_type == "friend_request":
                my_username = auth_username
                if not my_username:
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "请先登录"}))
                    continue
                target = msg.get("target", "").strip()
                if not target or target == my_username:
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "无效的目标用户"}))
                    continue
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (target,))
                    target_user = cur.fetchone()
                    if not target_user:
                        conn.close()
                        await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "用户不存在"}))
                        continue
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (my_username,))
                    my_user = cur.fetchone()
                    # 检查是否已经是好友
                    cur = conn.execute(
                        "SELECT id FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)",
                        (my_user["id"], target_user["id"], target_user["id"], my_user["id"])
                    )
                    if cur.fetchone():
                        conn.close()
                        await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "已发送过好友请求"}))
                        continue
                    conn.execute("INSERT INTO friends (user_id, friend_id, status) VALUES (?, ?, 'pending')",
                                 (my_user["id"], target_user["id"]))
                    conn.commit()
                    conn.close()
                    print(f"[好友] {my_username} 向 {target} 发送了好友请求")
                    await ws.send(json.dumps({"type": "friend_result", "success": True, "message": "好友请求已发送"}))
                    # 如果目标在线，通知
                    if target in connected_users:
                        try:
                            await connected_users[target].send(json.dumps({"type": "friend_request_received", "from": my_username}))
                        except:
                            pass
                except Exception as e:
                    print(f"[错误] 好友请求失败: {e}")
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "请求失败"}))

            elif msg_type == "friend_accept":
                my_username = auth_username
                if not my_username:
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "请先登录"}))
                    continue
                target = msg.get("target", "").strip()
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (my_username,))
                    my_user = cur.fetchone()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (target,))
                    target_user = cur.fetchone()
                    if not target_user:
                        conn.close()
                        await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "用户不存在"}))
                        continue
                    conn.execute("UPDATE friends SET status='accepted' WHERE user_id=? AND friend_id=?",
                                 (target_user["id"], my_user["id"]))
                    conn.commit()
                    conn.close()
                    print(f"[好友] {my_username} 接受了 {target} 的好友请求")
                    await ws.send(json.dumps({"type": "friend_result", "success": True, "message": "已添加好友"}))
                    if target in connected_users:
                        try:
                            await connected_users[target].send(json.dumps({"type": "friend_accepted", "from": my_username}))
                        except:
                            pass
                    # 广播更新好友列表给双方
                    for u in [my_username, target]:
                        if u in connected_users:
                            try:
                                fd = get_friends_data(u)
                                await connected_users[u].send(json.dumps({"type": "friend_list_updated", "friends": fd}))
                            except:
                                pass
                except Exception as e:
                    print(f"[错误] 接受好友失败: {e}")
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "操作失败"}))

            elif msg_type == "friend_reject":
                my_username = auth_username
                if not my_username:
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "请先登录"}))
                    continue
                target = msg.get("target", "").strip()
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (my_username,))
                    my_user = cur.fetchone()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (target,))
                    target_user = cur.fetchone()
                    if not target_user:
                        conn.close()
                        await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "用户不存在"}))
                        continue
                    conn.execute("DELETE FROM friends WHERE user_id=? AND friend_id=? AND status='pending'",
                                 (target_user["id"], my_user["id"]))
                    conn.commit()
                    conn.close()
                    await ws.send(json.dumps({"type": "friend_result", "success": True, "message": "已拒绝"}))
                except Exception as e:
                    print(f"[错误] 拒绝好友失败: {e}")
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "操作失败"}))

            elif msg_type == "friend_remove":
                my_username = auth_username
                if not my_username:
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "请先登录"}))
                    continue
                target = msg.get("target", "").strip()
                try:
                    conn = get_db()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (my_username,))
                    my_user = cur.fetchone()
                    cur = conn.execute("SELECT id FROM users WHERE username=?", (target,))
                    target_user = cur.fetchone()
                    if not target_user:
                        conn.close()
                        await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "用户不存在"}))
                        continue
                    conn.execute("DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)",
                                 (my_user["id"], target_user["id"], target_user["id"], my_user["id"]))
                    conn.commit()
                    conn.close()
                    print(f"[好友] {my_username} 删除了好友 {target}")
                    await ws.send(json.dumps({"type": "friend_result", "success": True, "message": "已删除好友"}))
                    # 通知对方
                    if target in connected_users:
                        try:
                            fd = get_friends_data(target)
                            await connected_users[target].send(json.dumps({"type": "friend_list_updated", "friends": fd}))
                        except:
                            pass
                except Exception as e:
                    print(f"[错误] 删除好友失败: {e}")
                    await ws.send(json.dumps({"type": "friend_result", "success": False, "message": "操作失败"}))

            elif msg_type == "friend_list":
                my_username = auth_username
                if not my_username:
                    await ws.send(json.dumps({"type": "friend_list_result", "success": False, "message": "请先登录"}))
                    continue
                fd = get_friends_data(my_username)
                await ws.send(json.dumps({"type": "friend_list_updated", "friends": fd}))

            elif msg_type == "leave_room":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role == "gm":
                    print(f"[房间] GM 离开房间 {room.code}，房间关闭")
                    room.broadcast({"type": "room_closed"})
                    rooms.pop(room.code, None)
                elif role == "player" and player_name:
                    print(f"[房间] {player_name} 离开房间 {room.code}")
                    if room.code in rooms:
                        room.players.pop(player_name, None)
                        room.player_chars.pop(player_name, None)
                        room.player_overload.pop(player_name, None)
                        room.player_rewards.pop(player_name, None)
                        room.player_penalties.pop(player_name, None)
                        room.broadcast({"type": "player_left", "players": room.player_list(), "playerChars": room.player_chars, "playerOverload": dict(room.player_overload), "playerRewards": dict(room.player_rewards), "playerPenalties": dict(room.player_penalties)})
                room = None
                role = None
                player_name = None
                await ws.send(json.dumps({"type": "room_left"}))

            elif msg_type == "create_room":
                if room:
                    await ws.send(json.dumps({"type": "error", "message": "已在房间中"}))
                    continue
                code = generate_room_code()
                room = Room(code, ws)
                rooms[code] = room
                role = "gm"
                await ws.send(json.dumps({
                    "type": "room_created",
                    "room": code,
                    "role": "gm",
                    "state": room.to_state(),
                }))
                print(f"[房间] GM 创建房间 {code}")

            elif msg_type == "join_room":
                if room:
                    await ws.send(json.dumps({"type": "error", "message": "已在房间中"}))
                    continue
                code = msg.get("room", "").upper()
                name = msg.get("name", "").strip()
                if not name:
                    await ws.send(json.dumps({"type": "error", "message": "请输入昵称"}))
                    continue
                if code not in rooms:
                    await ws.send(json.dumps({"type": "error", "message": "房间不存在"}))
                    continue
                if name in rooms[code].players or name == "GM":
                    await ws.send(json.dumps({"type": "error", "message": "昵称已被使用"}))
                    continue
                room = rooms[code]
                room.players[name] = ws
                # 存储角色数据
                char_data = msg.get("character")
                if char_data:
                    room.player_chars[name] = char_data
                # 存储 auth 用户名（用于持久化过载/奖赏/处分）
                auth_user = msg.get("username", "").strip()
                if auth_user:
                    room.player_usernames[name] = auth_user
                role = "player"
                player_name = name
                await ws.send(json.dumps({
                    "type": "room_joined",
                    "room": code,
                    "role": "player",
                    "name": name,
                    "state": room.to_state(),
                    "players": room.player_list(),
                    "playerChars": room.player_chars,
                }))
                room.broadcast({
                    "type": "player_joined",
                    "players": room.player_list(),
                    "playerChars": room.player_chars,
                    "playerOverload": dict(room.player_overload),
                    "playerRewards": dict(room.player_rewards),
                    "playerPenalties": dict(room.player_penalties),
                }, exclude=ws)
                print(f"[房间] {name} 加入房间 {code}")

            elif msg_type == "roll_dice":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                who = "GM" if role == "gm" else player_name
                roll_info = msg.get("rollInfo", {})
                # 过载来源：客户端发的 (QA) + 服务器存的手动过载
                client_overload = roll_info.get("overload", 0) if isinstance(roll_info, dict) else 0
                manual_overload = room.player_overload.get(who, 0) if who != "GM" else 0
                extra_overload = client_overload + manual_overload
                result = roll_dice()
                # 应用额外过载（三重升华优先，无视过载）
                overload_applied = 0
                if extra_overload > 0 and not result["isTriscendence"]:
                    for _ in range(extra_overload):
                        if result["threeCount"] > 0:
                            result["threeCount"] -= 1  # 移除3
                        result["chaos"] += 1          # 过载必定加混沌
                        result["effectiveChaos"] += 1
                        overload_applied += 1
                    # 过载后重新判定成败
                    result["success"] = result["threeCount"] >= 1
                    result["failure"] = not result["success"]
                    # 三个3的稳定规则：无混沌
                    if result["threeCount"] == 3:
                        result["effectiveChaos"] = 0
                result["totalChaos"] = room.chaos + result["effectiveChaos"]
                result["rolledBy"] = who
                result["type"] = "roll_result"
                result["rollInfo"] = roll_info
                result["overloadApplied"] = overload_applied

                # 带 aptitude 的异常能力掷骰：先不广播，让玩家 QA 调整
                aptitude = roll_info.get("aptitude") if isinstance(roll_info, dict) else None
                is_ability = roll_info.get("type") == "ability" if isinstance(roll_info, dict) else False
                if aptitude and is_ability and who != "GM":
                    result["pending"] = True
                    await ws.send(json.dumps(result))
                    room.broadcast({"type": "roll_pending", "rolledBy": who, "rollInfo": roll_info}, exclude=ws)
                    print(f"[骰子] {who} 投掷 (待QA调整): {result['results']} 过载+{overload_applied}")
                else:
                    room.chaos = result["totalChaos"]
                    room.history.append(result)
                    if len(room.history) > 100:
                        room.history = room.history[-100:]
                    room.broadcast(result)
                    info_str = f" (过载+{overload_applied})" if overload_applied else ""
                    print(f"[骰子] {who} 投掷: {result['results']}{info_str} 混沌+{result['effectiveChaos']}")

            elif msg_type == "clear_chaos":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以清空混沌"}))
                    continue
                room.chaos = 0
                room.broadcast({"type": "chaos_cleared", "totalChaos": 0})
                print(f"[混沌] GM 清空了房间 {room.code} 的混沌")

            elif msg_type == "update_qa":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以修改QA"}))
                    continue
                target = msg.get("target")
                qa_updates = msg.get("qa", {})
                if target in room.player_chars:
                    room.player_chars[target]["qa"] = qa_updates
                    room.broadcast({"type": "qa_updated", "target": target, "qa": qa_updates, "playerChars": room.player_chars})
                    print(f"[QA] GM 修改了 {target} 的QA")

            elif msg_type == "ts_restore_qa":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                who = "GM" if role == "gm" else player_name
                target = msg.get("target", who)
                qa_updates = msg.get("qa", {})
                if target in room.player_chars:
                    room.player_chars[target]["qa"] = qa_updates
                    room.broadcast({"type": "qa_updated", "target": target, "qa": qa_updates, "playerChars": room.player_chars})
                    print(f"[三重升华] {who} 补充了 {target} 的QA")

            elif msg_type == "update_overload":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以修改过载"}))
                    continue
                target = msg.get("target", "")
                new_val = msg.get("value", 0)
                target_username = room.player_usernames.get(target) or msg.get("username", "")
                room.player_overload[target] = max(0, min(9, new_val))
                room.broadcast({"type": "overload_updated", "target": target, "value": room.player_overload[target], "playerOverload": dict(room.player_overload), "targetUsername": target_username})
                print(f"[过载] GM 设置 {target} 过载={room.player_overload[target]}")
                # 持久化到数据库
                if target_username:
                    try:
                        conn = get_db()
                        conn.execute("UPDATE characters SET overload=? WHERE user_id=(SELECT id FROM users WHERE username=?)", (new_val, target_username))
                        conn.commit()
                        conn.close()
                    except:
                        pass

            elif msg_type == "update_reward":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以修改奖赏"}))
                    continue
                target = msg.get("target", "")
                delta = msg.get("delta", 0)
                cur = room.player_rewards.get(target, 0)
                new_val = max(0, cur + delta)
                target_username = room.player_usernames.get(target) or msg.get("username", "")
                room.player_rewards[target] = new_val
                room.broadcast({"type": "reward_updated", "target": target, "value": new_val, "playerRewards": dict(room.player_rewards), "targetUsername": target_username})
                print(f"[奖赏] GM 设置 {target} 奖赏={new_val}")
                # 持久化到数据库
                if target_username:
                    try:
                        conn = get_db()
                        conn.execute("UPDATE characters SET reward=? WHERE user_id=(SELECT id FROM users WHERE username=?)", (new_val, target_username))
                        conn.commit()
                        conn.close()
                    except:
                        pass

            elif msg_type == "ts_grant_reward":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                target = msg.get("target", "")
                delta = msg.get("delta", 3)
                cur = room.player_rewards.get(target, 0)
                new_val = max(0, cur + delta)
                target_username = room.player_usernames.get(target) or msg.get("username", "")
                room.player_rewards[target] = new_val
                room.broadcast({"type": "reward_updated", "target": target, "value": new_val, "playerRewards": dict(room.player_rewards), "targetUsername": target_username})
                print(f"[三重升华] {target} 获得 {delta} 奖赏")
                # 持久化到数据库
                if target_username:
                    try:
                        conn = get_db()
                        conn.execute("UPDATE characters SET reward=? WHERE user_id=(SELECT id FROM users WHERE username=?)", (new_val, target_username))
                        conn.commit()
                        conn.close()
                    except:
                        pass

            elif msg_type == "update_penalty":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以修改处分"}))
                    continue
                target = msg.get("target", "")
                delta = msg.get("delta", 0)
                cur = room.player_penalties.get(target, 0)
                new_val = max(0, cur + delta)
                target_username = room.player_usernames.get(target) or msg.get("username", "")
                room.player_penalties[target] = new_val
                room.broadcast({"type": "penalty_updated", "target": target, "value": new_val, "playerPenalties": dict(room.player_penalties), "targetUsername": target_username})
                print(f"[处分] GM 设置 {target} 处分={new_val}")
                # 持久化到数据库
                if target_username:
                    try:
                        conn = get_db()
                        conn.execute("UPDATE characters SET penalty=? WHERE user_id=(SELECT id FROM users WHERE username=?)", (new_val, target_username))
                        conn.commit()
                        conn.close()
                    except:
                        pass

            elif msg_type == "update_chaos":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以修改混沌"}))
                    continue
                delta = msg.get("delta", 0)
                room.chaos = max(0, room.chaos + delta)
                room.broadcast({"type": "chaos_updated", "totalChaos": room.chaos})
                print(f"[混沌] GM 调整混沌: {'+' if delta >=0 else ''}{delta} = {room.chaos}")

            elif msg_type == "reality_request":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "player":
                    await ws.send(json.dumps({"type": "error", "message": "只有玩家可以申请改变现实"}))
                    continue
                try:
                    desc = msg.get("description", "")
                    pname = player_name or "未知"
                    # 转发给GM
                    room.send_gm({"type": "reality_request", "player": pname, "description": desc})
                    await ws.send(json.dumps({"type": "reality_pending"}))
                    print(f"[现实] {pname} 申请改变现实: {desc[:50]}...")
                except Exception as e:
                    print(f"[错误] 处理现实请求异常: {e}")

            elif msg_type == "reality_approve":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以批准"}))
                    continue
                player_target = msg.get("player")
                aptitude = msg.get("aptitude", "")
                # 计算过载：QA为0 + 手动过载
                overload = 0
                if player_target in room.player_chars:
                    qa = room.player_chars[player_target].get("qa", {})
                    if qa.get(aptitude, 0) == 0:
                        overload += 1
                overload += room.player_overload.get(player_target, 0)
                # 自动掷骰
                who = player_target
                result = roll_dice()
                overload_applied = 0
                if overload > 0 and not result["isTriscendence"]:
                    for _ in range(overload):
                        if result["threeCount"] > 0:
                            result["threeCount"] -= 1
                        result["chaos"] += 1
                        result["effectiveChaos"] += 1
                        overload_applied += 1
                    result["success"] = result["threeCount"] >= 1
                    result["failure"] = not result["success"]
                    if result["threeCount"] == 3:
                        result["effectiveChaos"] = 0
                result["totalChaos"] = room.chaos + result["effectiveChaos"]
                result["rolledBy"] = who
                result["type"] = "roll_result"
                result["rollInfo"] = {"type": "reality", "aptitude": aptitude, "description": msg.get("description", "")}
                result["overloadApplied"] = overload_applied
                room.chaos = result["totalChaos"]
                room.history.append(result)
                if len(room.history) > 100:
                    room.history = room.history[-100:]
                room.broadcast(result)
                print(f"[现实] GM批准了 {who} 的改变现实 ({aptitude}) 过载+{overload_applied}")

            elif msg_type == "reality_reject":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                if role != "gm":
                    await ws.send(json.dumps({"type": "error", "message": "只有GM可以拒绝"}))
                    continue
                player_target = msg.get("player")
                room.send_player(player_target, {"type": "reality_rejected"})

            elif msg_type == "confirm_dice":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                who = "GM" if role == "gm" else player_name

                adjusted_results = msg.get("results")
                qa_spent = msg.get("qaSpent", {})
                roll_info = msg.get("rollInfo", {})
                overload_applied = msg.get("overloadApplied", 0)

                if not adjusted_results or len(adjusted_results) != 6:
                    await ws.send(json.dumps({"type": "error", "message": "无效的骰子结果"}))
                    continue
                if not all(1 <= v <= 4 for v in adjusted_results):
                    await ws.send(json.dumps({"type": "error", "message": "骰子值无效"}))
                    continue

                total_qa_spent = sum(qa_spent.values())

                # 扣 QA
                if total_qa_spent > 0 and who in room.player_chars:
                    char = room.player_chars[who]
                    if "qa" not in char:
                        await ws.send(json.dumps({"type": "error", "message": "角色没有QA数据"}))
                        continue
                    for apt, spent in qa_spent.items():
                        current = char["qa"].get(apt, 0)
                        if spent > current:
                            await ws.send(json.dumps({"type": "error", "message": f"{apt}的QA不足"}))
                            continue
                        char["qa"][apt] = current - spent

                # 重新分析骰子（三重升华只看原始结果，不是调出来的）
                three_count = adjusted_results.count(3)
                is_triscendence = msg.get("wasTriscendence", False)
                chaos = 0 if is_triscendence else (6 - three_count)
                effective_chaos = 0 if (is_triscendence or three_count == 3) else chaos

                result = {
                    "results": adjusted_results,
                    "threeCount": three_count,
                    "chaos": chaos,
                    "effectiveChaos": effective_chaos,
                    "success": three_count >= 1,
                    "failure": three_count == 0,
                    "isTriscendence": is_triscendence,
                    "totalChaos": room.chaos + effective_chaos,
                    "rolledBy": who,
                    "type": "roll_result",
                    "rollInfo": roll_info,
                    "overloadApplied": overload_applied,
                    "qaSpent": qa_spent,
                }

                room.chaos = result["totalChaos"]
                room.history.append(result)
                if len(room.history) > 100:
                    room.history = room.history[-100:]
                room.broadcast(result)

                # 广播 QA 更新
                if total_qa_spent > 0:
                    room.broadcast({"type": "qa_updated", "target": who, "qa": room.player_chars[who]["qa"], "playerChars": room.player_chars})

                print(f"[骰子] {who} 确认掷骰: {adjusted_results} QA消耗:{dict(qa_spent)} 混沌+{effective_chaos}")

            elif msg_type == "roll_extra":
                if not room:
                    await ws.send(json.dumps({"type": "error", "message": "不在房间中"}))
                    continue
                who = "GM" if role == "gm" else player_name
                dice_list = msg.get("dice", [])

                rolls = []
                grand_total = 0
                for item in dice_list:
                    sides = item.get("sides", 6)
                    count = item.get("count", 0)
                    if count <= 0 or sides <= 0:
                        continue
                    values = [random.randint(1, sides) for _ in range(count)]
                    total = sum(values)
                    rolls.append({"sides": sides, "count": count, "values": values, "total": total})
                    grand_total += total

                if not rolls:
                    await ws.send(json.dumps({"type": "error", "message": "没有要掷的骰子"}))
                    continue

                room.broadcast({
                    "type": "extra_roll_result",
                    "rolls": rolls,
                    "grandTotal": grand_total,
                    "rolledBy": who,
                })
                detail = " + ".join(f"{r['count']}d{r['sides']}={r['total']}" for r in rolls)
                print(f"[额外骰子] {who} 投掷: {detail} 总值={grand_total}")

            else:
                await ws.send(json.dumps({"type": "error", "message": f"未知消息: {msg_type}"}))

    except websockets.ConnectionClosed:
        pass
    finally:
        connected.discard(ws)
        if auth_username:
            connected_users.pop(auth_username, None)
            # 通知好友离线
            for u in list(connected_users.keys()):
                try:
                    fd = get_friends_data(u)
                    await connected_users[u].send(json.dumps({"type": "friend_list_updated", "friends": fd}))
                except:
                    pass
        if room:
            if role == "gm":
                print(f"[房间] GM 离开房间 {room.code}，房间关闭")
                room.broadcast({"type": "room_closed"})
                rooms.pop(room.code, None)
            elif role == "player" and player_name:
                print(f"[房间] {player_name} 离开房间 {room.code}")
                if room.code in rooms:
                    room.players.pop(player_name, None)
                    room.player_chars.pop(player_name, None)
                    room.player_overload.pop(player_name, None)
                    room.player_rewards.pop(player_name, None)
                    room.player_penalties.pop(player_name, None)
                    room.broadcast({"type": "player_left", "players": room.player_list(), "playerChars": room.player_chars, "playerOverload": dict(room.player_overload), "playerRewards": dict(room.player_rewards), "playerPenalties": dict(room.player_penalties)})


# ===== 启动服务（HTTP + WebSocket 同端口） =====
async def process_request(path, request_headers):
    """处理 HTTP 请求。返回 None 让 WebSocket 升级通过。"""
    # 检测 WebSocket 升级请求 => 放行
    upgrade = request_headers.get("Upgrade", "")
    if upgrade.lower() == "websocket":
        return None

    if path == "/":
        path = "/index.html"
    path = path.split("?")[0]

    # API 端点
    if path == "/api/server-info":
        body = json.dumps({"ip": LOCAL_IP, "wsPort": PORT}).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache",
        }
        return (200, headers, body)

    # 静态文件
    file_path = STATIC_DIR + path
    real = os.path.realpath(file_path)
    if not real.startswith(STATIC_DIR) or not os.path.isfile(real):
        return (404, {}, b"Not Found")

    mime_type, _ = mimetypes.guess_type(real)
    if mime_type is None:
        mime_type = "application/octet-stream"

    with open(real, "rb") as f:
        body = f.read()

    headers = {
        "Content-Type": mime_type,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
    }
    return (200, headers, body)


async def main():
    print("=" * 55)
    print("  三角机构 - 联机服务器")
    print("=" * 55)
    print(f"  地址: http://{LOCAL_IP}:{PORT}")
    print(f"  WS  : ws://{LOCAL_IP}:{PORT}")
    print(f"  本机: http://127.0.0.1:{PORT}")
    print(f"  手机: http://{LOCAL_IP}:{PORT}")
    print(f"\n  同一端口提供 HTTP + WebSocket")
    print(f"  按 Ctrl+C 停止")
    print("=" * 55)

    stop_event = asyncio.Event()

    async with websockets.serve(
        handle_ws,
        HOST,
        PORT,
        ping_interval=30,
        ping_timeout=10,
        process_request=process_request,
    ):
        print(f"\n[就绪] 服务器已启动！")

        try:
            await stop_event.wait()
        except (asyncio.CancelledError, KeyboardInterrupt):
            pass

    print("\n[关闭] 服务器已停止")


if __name__ == "__main__":
    asyncio.run(main())
