// ===== 三角机构 - 联机网络模块 =====

const Network = {
  ws: null,
  roomCode: null,
  role: null,      // "gm" | "player"
  playerName: null,
  isConnected: false,

  callbacks: {},

  /** 连接 WebSocket 服务器 */
  connect(host) {
    // 如果已有连接，直接返回
    if (this.isConnected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(host);
      } catch (e) {
        reject(new Error('无法连接到服务器'));
        return;
      }

      this.ws.onopen = () => {
        this.isConnected = true;
        resolve();
      };

      this.ws.onerror = () => {
        reject(new Error('连接失败'));
      };

      this.ws.onclose = () => {
        this.isConnected = false;
        this.roomCode = null;
        this.role = null;
        this.playerName = null;
        this.fire('disconnected');
      };

      this.ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          this.handleMessage(msg);
        } catch (err) {
          console.error('消息解析失败:', err);
        }
      };
    });
  },

  /** 消息分发 */
  handleMessage(msg) {
    try {
      const type = msg.type;
      switch (type) {
        case 'register_result':
          this.fire('register_result', msg);
          break;
        case 'login_result':
          this.fire('login_result', msg);
          break;
        case 'save_character_result':
          this.fire('save_character_result', msg);
          break;
        case 'update_character_result':
          this.fire('update_character_result', msg);
          break;
        case 'delete_character_result':
          this.fire('delete_character_result', msg);
          break;
        case 'friend_search_result':
          this.fire('friend_search_result', msg);
          break;
        case 'friend_result':
          this.fire('friend_result', msg);
          break;
        case 'friend_list_result':
          this.fire('friend_list_result', msg);
          break;
        case 'friend_list_updated':
          this.fire('friend_list_updated', msg);
          break;
        case 'friend_request_received':
          this.fire('friend_request_received', msg);
          break;
        case 'friend_accepted':
          this.fire('friend_accepted', msg);
          break;
        case 'room_created':
          this.roomCode = msg.room;
          this.role = 'gm';
          this.fire('room_created', msg);
          break;
        case 'room_joined':
          this.roomCode = msg.room;
          this.role = 'player';
          this.playerName = msg.name;
          this.fire('room_joined', msg);
          break;
        case 'roll_result':
          this.fire('roll_result', msg);
          break;
        case 'chaos_cleared':
          this.fire('chaos_cleared', msg);
          break;
        case 'player_joined':
          this.fire('player_list', { players: msg.players, playerChars: msg.playerChars });
          break;
        case 'player_left':
          this.fire('player_list', { players: msg.players, playerChars: msg.playerChars });
          break;
        case 'qa_updated':
          this.fire('qa_updated', msg);
          break;
        case 'reality_request':
          this.fire('reality_request', msg);
          break;
        case 'reality_pending':
          this.fire('reality_pending', msg);
          break;
        case 'reality_rejected':
          this.fire('reality_rejected', msg);
          break;
        case 'overload_updated':
          this.fire('overload_updated', msg);
          break;
        case 'chaos_updated':
          this.fire('chaos_updated', msg);
          break;
        case 'roll_pending':
          this.fire('roll_pending', msg);
          break;
        case 'extra_roll_result':
          this.fire('extra_roll_result', msg);
          break;
        case 'reward_updated':
          this.fire('reward_updated', msg);
          break;
        case 'penalty_updated':
          this.fire('penalty_updated', msg);
          break;
        case 'room_closed':
          this.fire('room_closed');
          break;
        case 'error':
          this.fire('error', msg);
          break;
        default:
          this.fire('unknown', msg);
      }
    } catch(e) {
      console.error('消息处理错误:', e);
    }
  },

  /** 创建房间（GM） */
  createRoom() {
    this.send({ type: 'create_room' });
  },

  /** 加入房间 */
  joinRoom(room, name, character, username) {
    this.playerName = name;
    const msg = { type: 'join_room', room, name, username: username || '' };
    if (character) {
      msg.character = {
        anomaly: character.anomaly,
        reality: character.reality,
        competency: character.competency,
        qa: character.qa,
      };
    }
    this.send(msg);
  },

  /** 请求掷骰 */
  rollDice() {
    this.send({ type: 'roll_dice' });
  },

  /** 清空混沌（GM only） */
  clearChaos() {
    this.send({ type: 'clear_chaos' });
  },

  /** 确认掷骰（QA 调整后） */
  sendConfirmDice(results, qaSpent, rollInfo, overloadApplied, wasTriscendence) {
    this.send({ type: 'confirm_dice', results, qaSpent, rollInfo, overloadApplied, wasTriscendence });
  },

  /** 发送消息 */
  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  },

  /** 断开连接 */
  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.roomCode = null;
    this.role = null;
    this.playerName = null;
    this.isConnected = false;
  },

  // ===== 事件系统 =====
  on(event, cb) {
    if (!this.callbacks[event]) this.callbacks[event] = [];
    this.callbacks[event].push(cb);
  },

  off(event, cb) {
    if (!this.callbacks[event]) return;
    this.callbacks[event] = this.callbacks[event].filter(c => c !== cb);
  },

  fire(event, data) {
    (this.callbacks[event] || []).forEach(cb => cb(data));
  },
};
