// ===== 三角机构 - 骰子台 App =====

const EXTRA_DICE_TYPES = [
  { sides: 6, label: 'd6' },
  { sides: 8, label: 'd8' },
  { sides: 10, label: 'd10' },
  { sides: 12, label: 'd12' },
  { sides: 20, label: 'd20' },
  { sides: 100, label: 'd100' },
];

const App = {
  state: {
    chaos: 0,
    isRolling: false,
    history: [],
    players: [],
    playerChars: {},
    playerOverload: {},
    playerRewards: {},
    playerPenalties: {},
    extraDiceCounts: { 6: 1, 8: 0, 10: 0, 12: 0, 20: 1, 100: 0 },
  },

  /** 初始化 */
  init() {
    this.bindEvents();
    this.initLobby();
    this.autoDetectIp();
    this.renderChaos();
    this.renderHistory();
    this.tryReconnect();
    this.initQAAdjustMode();
    this.initExtraDice();
  },

  /** 尝试重连（刷新页面后自动回到房间） */
  async tryReconnect() {
    let session;
    try {
      const raw = sessionStorage.getItem('ta_session');
      if (raw) session = JSON.parse(raw);
    } catch(e) {}
    if (!session || !session.room || !session.name) return;
    // 超过5分钟的会话不重连
    if (Date.now() - (session.time || 0) > 300000) {
      this.clearSession();
      return;
    }

    const ipInput = document.getElementById(session.role === 'gm' ? 'serverIpCreate' : 'serverIpJoin');
    if (ipInput) ipInput.value = session.ip || '';

    try {
      const host = `ws://${session.ip || '127.0.0.1'}:8080`;
      await Network.connect(host);

      const timeout = setTimeout(() => {
        Network.disconnect();
        this.clearSession();
      }, 5000);

      if (session.role === 'gm') {
        Network.createRoom();
        Network.on('room_created', (msg) => {
          clearTimeout(timeout);
          this.state.chaos = msg.state.chaos || 0;
          if (msg.state && msg.state.playerRewards) this.state.playerRewards = msg.state.playerRewards;
          if (msg.state && msg.state.playerPenalties) this.state.playerPenalties = msg.state.playerPenalties;
          this.renderChaos();
          this.enterRoom(msg.room, 'gm');
        });
        Network.on('error', () => {
          clearTimeout(timeout);
          Network.disconnect();
          this.clearSession();
        });
      } else {
        const char = Character.loadFromLocal();
        Network.joinRoom(session.room, session.name, char);
        Network.on('room_joined', (msg) => {
          clearTimeout(timeout);
          this.state.chaos = msg.state.chaos || 0;
          if (msg.playerChars) this.state.playerChars = msg.playerChars;
          if (msg.state && msg.state.playerRewards) this.state.playerRewards = msg.state.playerRewards;
          if (msg.state && msg.state.playerPenalties) this.state.playerPenalties = msg.state.playerPenalties;
          this.renderChaos();
          this.enterRoom(msg.room, 'player');
        });
        Network.on('error', () => {
          clearTimeout(timeout);
          Network.disconnect();
          this.clearSession();
        });
      }
    } catch(e) {
      this.clearSession();
    }
  },

  /** 保存会话（用于刷新重连） */
  saveSession(room, role, ip) {
    try {
      sessionStorage.setItem('ta_session', JSON.stringify({
        room, role, ip,
        name: Network.playerName || '',
        time: Date.now(),
      }));
    } catch(e) {}
  },

  /** 清除会话 */
  clearSession() {
    try { sessionStorage.removeItem('ta_session'); } catch(e) {}
  },

  /** 绑定事件 */
  bindEvents() {
    // 大厅
    document.querySelectorAll('.lobby-tab').forEach(tab => {
      tab.addEventListener('click', () => this.switchTab(tab.dataset.tab));
    });
    document.getElementById('createRoomBtn').addEventListener('click', () => this.createRoom());
    document.getElementById('joinRoomBtn').addEventListener('click', () => this.joinRoom());
    document.getElementById('roomCodeInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.joinRoom();
    });
    document.getElementById('playerNameInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.joinRoom();
    });

    // 房间
    document.getElementById('rollBtn').addEventListener('click', () => this.showRollModal());
    document.getElementById('clearChaosBtn').addEventListener('click', () => this.clearChaos());
    document.getElementById('chaosPlusBtn').addEventListener('click', () => this.adjustChaos(1));
    document.getElementById('chaosMinusBtn').addEventListener('click', () => this.adjustChaos(-1));
    document.getElementById('clearHistoryBtn').addEventListener('click', () => this.clearHistory());
    document.getElementById('leaveRoomBtn').addEventListener('click', () => this.leaveRoom());
    document.querySelector('h1').addEventListener('dblclick', () => this.forceUnlock());
    document.getElementById('myCharBtn').addEventListener('click', () => {
      const name = Network.playerName || '我';
      this.showCharDetail(name);
    });
    document.getElementById('rollModalCloseBtn').addEventListener('click', () => this.closeRollModal());
    document.getElementById('rollModal').addEventListener('click', (e) => {
      if (e.target === document.getElementById('rollModal')) this.closeRollModal();
    });

    // 角色
    document.addEventListener('character-created', (e) => this.onCharCreated(e.detail));
    document.getElementById('charDetailCloseBtn').addEventListener('click', () => this.closeCharDetail());
    // 点击遮罩关闭
    document.getElementById('charDetailOverlay').addEventListener('click', (e) => {
      if (e.target === document.getElementById('charDetailOverlay')) this.closeCharDetail();
    });

    // QA 调整
    document.getElementById('confirmQABtn').addEventListener('click', () => this.confirmQARoll());
    document.getElementById('qaDieCloseBtn').addEventListener('click', () => this.closeQADiePicker());
    document.getElementById('qaDieOverlay').addEventListener('click', (e) => {
      if (e.target === document.getElementById('qaDieOverlay')) this.closeQADiePicker();
    });

    // 额外骰子
    document.getElementById('extraDiceToggle').addEventListener('click', () => this.toggleExtraDice());
    document.getElementById('rollExtraBtn').addEventListener('click', () => this.rollExtraDice());
  },

  // ===== 大厅逻辑 =====

  initLobby() {
    this.setStatus('');
    this.initAuth();
  },

  // ===== 注册/登录系统 =====

  authState: {
    connected: false,
    username: null,
    userId: null,
    characters: [],      // 服务器上的角色列表
  },

  initAuth() {
    // 欢迎页 → 登录/注册表单
    document.getElementById('showLoginBtn').addEventListener('click', () => this.showLoginForm());
    document.getElementById('showRegisterBtn').addEventListener('click', () => this.showRegisterForm());
    document.getElementById('authBackBtn').addEventListener('click', () => this.showWelcome());
    document.getElementById('loginBtn').addEventListener('click', () => this.doLogin());
    document.getElementById('registerBtn').addEventListener('click', () => this.doRegister());
    document.getElementById('logoutBtn').addEventListener('click', () => this.doLogout());
    document.getElementById('loginPassword').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.doLogin();
    });
    document.getElementById('registerPassword').addEventListener('keydown', e => {
      if (e.key === 'Enter') this.doRegister();
    });
    this.initFriends();
  },

  showWelcome() {
    document.getElementById('welcomeCard').classList.remove('hidden');
    document.getElementById('authCard').classList.add('hidden');
    document.getElementById('loginError').textContent = '';
    document.getElementById('registerError').textContent = '';
  },

  showLoginForm() {
    document.getElementById('welcomeCard').classList.add('hidden');
    document.getElementById('authCard').classList.remove('hidden');
    document.getElementById('panel-login').classList.remove('hidden');
    document.getElementById('panel-register').classList.add('hidden');
    document.getElementById('authFormTitle').textContent = '登录';
    document.getElementById('loginError').textContent = '';
  },

  showRegisterForm() {
    document.getElementById('welcomeCard').classList.add('hidden');
    document.getElementById('authCard').classList.remove('hidden');
    document.getElementById('panel-login').classList.add('hidden');
    document.getElementById('panel-register').classList.remove('hidden');
    document.getElementById('authFormTitle').textContent = '注册';
    document.getElementById('registerError').textContent = '';
  },

  setLoginError(msg) {
    document.getElementById('loginError').textContent = msg;
  },

  setRegisterError(msg) {
    document.getElementById('registerError').textContent = msg;
  },

  /** 连接 auth 服务器（和房间共用同一连接） */
  async ensureAuthConnection() {
    if (this.authState.connected && Network.isConnected) return true;
    try {
      const host = this.getWsHost('gm');
      await Network.connect(host);
      this.authState.connected = true;
      return true;
    } catch(e) {
      this.setLoginError('无法连接服务器');
      return false;
    }
  },

  async doRegister() {
    const username = document.getElementById('registerUsername').value.trim();
    const password = document.getElementById('registerPassword').value.trim();
    if (!username || !password) {
      this.setRegisterError('请填写用户名和密码');
      return;
    }

    const ok = await this.ensureAuthConnection();
    if (!ok) return;

    const btn = document.getElementById('registerBtn');
    btn.disabled = true;
    this.setRegisterError('');

    Network.send({ type: 'register', username, password });

    Network.on('register_result', (msg) => {
      btn.disabled = false;
      if (msg.success) {
        // 注册成功，自动登录
        this.setRegisterError('');
        this.showLoginForm();
        document.getElementById('loginUsername').value = username;
        document.getElementById('loginPassword').value = password;
        // 自动点登录
        setTimeout(() => this.doLogin(), 300);
      } else {
        this.setRegisterError(msg.message);
      }
      Network.off('register_result');
    });
  },

  async doLogin() {
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value.trim();
    if (!username || !password) {
      this.setLoginError('请输入用户名和密码');
      return;
    }

    const ok = await this.ensureAuthConnection();
    if (!ok) return;

    const btn = document.getElementById('loginBtn');
    btn.disabled = true;
    this.setLoginError('登录中...');

    Network.send({ type: 'login', username, password });

    Network.on('login_result', (msg) => {
      btn.disabled = false;
      if (msg.success) {
        this.authState.username = msg.username;
        this.authState.userId = msg.userId;
        this.authState.characters = msg.characters || [];
        this.friendState.list = msg.friends || [];
        this.updateMenuBadges();
        // 登录后检查是否有角色
        if (this.authState.characters.length === 0) {
          // 没有角色 → 直接创建角色
          this.setLoginError('');
          this.showWelcome();
          Character.startNew();
        } else {
          this.showLoggedIn();
        }
      } else {
        this.setLoginError(msg.message);
      }
      Network.off('login_result');
    });
  },

  showLoggedIn() {
    document.getElementById('menuBtn').classList.remove('hidden');
    document.getElementById('welcomeCard').classList.add('hidden');
    document.getElementById('authCard').classList.add('hidden');
    document.getElementById('authLoggedIn').classList.remove('hidden');
    document.getElementById('loggedInUsername').textContent = this.authState.username;
    document.getElementById('lobbyGated').classList.remove('hidden');

    // 如果有角色，尝试同步到本地
    if (this.authState.characters.length > 0) {
      const latest = this.authState.characters[this.authState.characters.length - 1];
      if (latest.anomaly) {
        const charData = {
          anomaly: latest.anomaly,
          reality: latest.reality,
          competency: latest.competency,
          qa: latest.qa || {},
          qaTotal: latest.qaTotal || 0,
          answers: latest.answers || [],
          relationships: latest.relationships || [],
          id: latest.id,
          overload: latest.overload || 0,
          reward: latest.reward || 0,
          penalty: latest.penalty || 0,
        };
        Character.char = charData;
        Character.saveToLocal();
        // 同步到房间状态（大厅查看时会用到）
        this.state.playerOverload[this.authState.username] = charData.overload;
        this.state.playerRewards[this.authState.username] = charData.reward;
        this.state.playerPenalties[this.authState.username] = charData.penalty;
      }
    }
    // 初始化好友数据（从登录响应获取或刷新）
    this.refreshFriends();
  },

  doLogout() {
    this.authState.username = null;
    this.authState.userId = null;
    this.authState.characters = [];
    this.authState.connected = false;
    Network.disconnect();

    document.getElementById('menuBtn').classList.add('hidden');
    document.getElementById('authLoggedIn').classList.add('hidden');
    document.getElementById('lobbyGated').classList.add('hidden');
    document.getElementById('loginUsername').value = '';
    document.getElementById('loginPassword').value = '';
    document.getElementById('loginError').textContent = '';
    this.showWelcome();
  },

  /** 保存角色到服务器（登录状态下） */
  saveCharacterToServer(charData, cb) {
    if (!this.authState.username) {
      if (cb) cb(false);
      return;
    }
    Network.send({ type: 'save_character', username: this.authState.username, character: charData });

    const handler = (msg) => {
      if (msg.success) {
        charData.id = msg.characterId;
        // 更新本地列表
        const existing = this.authState.characters.findIndex(c => c.id === charData.id);
        if (existing >= 0) {
          this.authState.characters[existing] = { ...charData };
        } else {
          this.authState.characters.push({ ...charData });
        }
      }
      if (cb) cb(msg.success);
      Network.off('save_character_result', handler);
    };
    Network.on('save_character_result', handler);
  },

  /** 更新已有角色到服务器 */
  updateCharacterToServer(charData, cb) {
    if (!this.authState.username || !charData.id) {
      if (cb) cb(false);
      return;
    }
    Network.send({ type: 'update_character', username: this.authState.username, character: charData });

    const handler = (msg) => {
      if (msg.success) {
        const idx = this.authState.characters.findIndex(c => c.id === charData.id);
        if (idx >= 0) this.authState.characters[idx] = { ...charData };
      }
      if (cb) cb(msg.success);
      Network.off('update_character_result', handler);
    };
    Network.on('update_character_result', handler);
  },

  // ===== 顶部菜单 =====

  initFriends() {
    // 菜单按钮
    document.getElementById('menuBtn').addEventListener('click', () => this.showMenu());
    document.getElementById('menuCloseBtn').addEventListener('click', () => this.closeMenu());
    document.getElementById('menuOverlay').addEventListener('click', (e) => {
      if (e.target === document.getElementById('menuOverlay')) this.closeMenu();
    });

    // 菜单导航
    document.querySelectorAll('.menu-item[data-view]').forEach(item => {
      item.addEventListener('click', () => this.navigateMenu(item.dataset.view));
    });
    document.querySelectorAll('.menu-back-btn').forEach(btn => {
      btn.addEventListener('click', () => this.navigateMenu('home'));
    });

    // 添加好友
    document.getElementById('menuAddFriendBtn').addEventListener('click', () => this.showFriendSearch());
    document.getElementById('friendSearchCloseBtn').addEventListener('click', () => this.closeFriendSearch());
    document.getElementById('friendSearchOverlay').addEventListener('click', (e) => {
      if (e.target === document.getElementById('friendSearchOverlay')) this.closeFriendSearch();
    });
    document.getElementById('friendSearchInput').addEventListener('input', () => this.doFriendSearch());
    document.getElementById('friendSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.doFriendSearch();
    });

    // 好友事件监听
    Network.on('friend_list_updated', (msg) => {
      if (msg.friends) this.friendState.list = msg.friends;
      this.updateMenuBadges();
      this.renderMenuFriends();
      this.renderMenuRequests();
    });
    Network.on('friend_request_received', (msg) => {
      this.showToast(`📩 ${msg.from} 请求加你为好友`);
      this.refreshFriends();
    });
    Network.on('friend_accepted', (msg) => {
      this.showToast(`✅ ${msg.from} 接受了你的好友请求`);
      this.refreshFriends();
    });
  },

  friendState: {
    list: [],
  },

  refreshFriends() {
    if (this.authState.username) {
      Network.send({ type: 'friend_list' });
    }
  },

  showMenu() {
    document.getElementById('menuOverlay').classList.remove('hidden');
    this.navigateMenu('home');
    this.refreshFriends();
  },

  closeMenu() {
    document.getElementById('menuOverlay').classList.add('hidden');
  },

  navigateMenu(view) {
    document.getElementById('menuHome').classList.toggle('hidden', view !== 'home');
    document.getElementById('menuFriendsView').classList.toggle('hidden', view !== 'friends');
    document.getElementById('menuRequestsView').classList.toggle('hidden', view !== 'requests');

    if (view === 'profile') {
      this.closeMenu();
      this.showCharDetail(this.authState.username || '我');
    } else if (view === 'friends') {
      this.renderMenuFriends();
    } else if (view === 'requests') {
      this.renderMenuRequests();
    }
  },

  updateMenuBadges() {
    const list = this.friendState.list || [];
    const accepted = list.filter(f => f.status === 'accepted').length;
    const pending = list.filter(f => f.status === 'pending' && f.direction === 'received').length;
    document.getElementById('menuFriendBadge').textContent = accepted;
    document.getElementById('menuRequestBadge').textContent = pending;
  },

  renderMenuFriends() {
    const container = document.getElementById('menuFriendList');
    const list = (this.friendState.list || []).filter(f => f.status === 'accepted');
    if (list.length === 0) {
      container.innerHTML = '<div class="friend-empty">还没有好友</div>';
      return;
    }
    container.innerHTML = list.map(f => {
      const dot = f.online ? '🟢' : '⚪';
      return `<div class="menu-friend-item">
        <span>${dot}</span>
        <span class="friend-name">${this.escapeHtml(f.username)}</span>
        <button class="friend-btn remove" data-target="${this.escapeHtml(f.username)}">移除</button>
      </div>`;
    }).join('');
    container.querySelectorAll('.friend-btn.remove').forEach(btn => {
      btn.addEventListener('click', () => {
        if (confirm(`确定删除好友 ${btn.dataset.target}？`)) {
          Network.send({ type: 'friend_remove', target: btn.dataset.target });
        }
      });
    });
  },

  renderMenuRequests() {
    const container = document.getElementById('menuRequestList');
    const list = (this.friendState.list || []).filter(f => f.status === 'pending' && f.direction === 'received');
    if (list.length === 0) {
      container.innerHTML = '<div class="friend-empty">暂无好友申请</div>';
      return;
    }
    container.innerHTML = list.map(f =>
      `<div class="menu-friend-item">
        <span>📩</span>
        <span class="friend-name">${this.escapeHtml(f.username)}</span>
        <div class="friend-actions">
          <button class="friend-btn accept" data-target="${this.escapeHtml(f.username)}">接受</button>
          <button class="friend-btn reject" data-target="${this.escapeHtml(f.username)}">拒绝</button>
        </div>
      </div>`
    ).join('');
    container.querySelectorAll('.friend-btn.accept').forEach(btn => {
      btn.addEventListener('click', () => Network.send({ type: 'friend_accept', target: btn.dataset.target }));
    });
    container.querySelectorAll('.friend-btn.reject').forEach(btn => {
      btn.addEventListener('click', () => Network.send({ type: 'friend_reject', target: btn.dataset.target }));
    });
  },

  showFriendSearch() {
    this.closeMenu();
    document.getElementById('friendSearchOverlay').classList.remove('hidden');
    document.getElementById('friendSearchInput').value = '';
    document.getElementById('friendSearchResults').innerHTML = '';
    document.getElementById('friendSearchInput').focus();
  },

  closeFriendSearch() {
    document.getElementById('friendSearchOverlay').classList.add('hidden');
  },

  doFriendSearch() {
    const query = document.getElementById('friendSearchInput').value.trim();
    const results = document.getElementById('friendSearchResults');
    if (!query || query.length < 1) {
      results.innerHTML = '';
      return;
    }
    Network.send({ type: 'friend_search', query });

    const handler = (msg) => {
      Network.off('friend_search_result', handler);
      if (!msg.success || !msg.users) {
        results.innerHTML = '<div class="friend-empty">搜索失败</div>';
        return;
      }
      const users = msg.users.filter(u => u.username !== this.authState.username);
      const friendNames = new Set((this.friendState.list || []).map(f => f.username));
      const available = users.filter(u => !friendNames.has(u.username));
      if (available.length === 0) {
        results.innerHTML = '<div class="friend-empty">没有找到可添加的用户</div>';
        return;
      }
      results.innerHTML = available.map(u =>
        `<div class="friend-search-item">
          <span>${this.escapeHtml(u.username)}</span>
          <button class="btn btn-small friend-send-btn" data-target="${this.escapeHtml(u.username)}">添加</button>
        </div>`
      ).join('');
      results.querySelectorAll('.friend-send-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          Network.send({ type: 'friend_request', target: btn.dataset.target });
          this.showToast(`📨 已发送好友请求给 ${btn.dataset.target}`);
          this.closeFriendSearch();
        });
      });
    };
    Network.on('friend_search_result', handler);
  },

  /** 角色创建完成回调 */
  onCharCreated(char) {
    // 角色创建完成 → 显示登录后界面
    this.showLoggedIn();
  },

  switchTab(tab) {
    document.querySelectorAll('.lobby-tab').forEach(t => t.classList.remove('active'));
    document.querySelector(`.lobby-tab[data-tab="${tab}"]`).classList.add('active');
    document.getElementById('panel-create').classList.toggle('hidden', tab !== 'create');
    document.getElementById('panel-join').classList.toggle('hidden', tab !== 'join');
    this.setStatus('');
  },

  setStatus(msg, isError) {
    const el = document.getElementById('lobbyStatus');
    el.textContent = msg;
    el.className = 'lobby-status' + (isError ? ' error' : '');
  },

  /** GM 创建房间 */
  async createRoom() {
    const btn = document.getElementById('createRoomBtn');
    btn.disabled = true;
    this.setStatus('正在连接服务器...');

    try {
      if (!Network.isConnected) {
        const host = this.getWsHost('gm');
        await Network.connect(host);
      }

      Network.createRoom();

      Network.on('room_created', (msg) => {
        if (msg.state && msg.state.playerRewards) this.state.playerRewards = msg.state.playerRewards;
        if (msg.state && msg.state.playerPenalties) this.state.playerPenalties = msg.state.playerPenalties;
        this.enterRoom(msg.room, 'gm');
      });

      Network.on('error', (msg) => {
        this.setStatus(msg.message, true);
        Network.disconnect();
        btn.disabled = false;
      });

      // 超时保护
      setTimeout(() => {
        if (!Network.roomCode) {
          this.setStatus('连接超时，请检查服务器', true);
          Network.disconnect();
          btn.disabled = false;
        }
      }, 5000);

    } catch (e) {
      this.setStatus('无法连接到服务器: ' + e.message, true);
      btn.disabled = false;
    }
  },

  /** 玩家加入房间 */
  async joinRoom() {
    const code = document.getElementById('roomCodeInput').value.trim().toUpperCase();
    const name = document.getElementById('playerNameInput').value.trim();

    if (!code) {
      this.setStatus('请输入房间号', true);
      return;
    }
    if (!name) {
      this.setStatus('请输入昵称', true);
      return;
    }
    if (code.length !== 4) {
      this.setStatus('房间号为4位字母', true);
      return;
    }

    const btn = document.getElementById('joinRoomBtn');
    btn.disabled = true;
    this.setStatus('正在连接服务器...');

    try {
      if (!Network.isConnected) {
        const host = this.getWsHost('player');
        await Network.connect(host);
      }

      const char = Character.loadFromLocal();
      Network.joinRoom(code, name, char, this.authState.username || '');

      Network.on('room_joined', (msg) => {
        this.state.chaos = msg.state.chaos || 0;
        if (msg.playerChars) this.state.playerChars = msg.playerChars;
        if (msg.state && msg.state.playerOverload) this.state.playerOverload = msg.state.playerOverload;
        if (msg.state && msg.state.playerRewards) this.state.playerRewards = msg.state.playerRewards;
        if (msg.state && msg.state.playerPenalties) this.state.playerPenalties = msg.state.playerPenalties;
        this.renderChaos();
        this.enterRoom(msg.room, 'player');
      });

      Network.on('error', (msg) => {
        this.setStatus(msg.message, true);
        Network.disconnect();
        btn.disabled = false;
      });

      setTimeout(() => {
        if (!Network.roomCode) {
          this.setStatus('连接超时', true);
          Network.disconnect();
          btn.disabled = false;
        }
      }, 5000);

    } catch (e) {
      this.setStatus('无法连接: ' + e.message, true);
      btn.disabled = false;
    }
  },

  /** 进入房间 */
  enterRoom(roomCode, role) {
    // 切换视图
    document.getElementById('view-lobby').classList.add('hidden');
    document.getElementById('view-room').classList.remove('hidden');

    // 切换为房间布局
    document.getElementById('app').classList.add('room-active');
    // 更新房间信息
    document.getElementById('roomCodeDisplay').textContent = roomCode;

    // 显示服务器IP（取当前输入框或API检测到的IP）
    const serverIp = this.getCurrentServerIp();
    document.getElementById('roomServerIp').textContent = serverIp;

    const badge = document.getElementById('roleBadge');
    badge.textContent = role === 'gm' ? 'GM' : '玩家';
    badge.className = 'room-role-badge role-' + role;

    // 清空按钮：仅GM可见
    const chaosControls = document.querySelector('.chaos-controls');
    if (chaosControls) {
      chaosControls.style.display = role === 'gm' ? 'flex' : 'none';
    }

    // 更新我的角色栏
    this.updateMyCharBar();

    // 保存会话（刷新重连用）
    this.saveSession(roomCode, role, serverIp);

    // 绑定网络事件
    this.bindNetworkEvents();
  },

  /** 离开房间（保留连接，不掉登录） */
  leaveRoom() {
    this.exitQAAdjustMode();
    this.clearSession();
    if (Network.isConnected) {
      Network.send({ type: 'leave_room' });
    }
    Network.roomCode = null;
    Network.role = null;
    Network.playerName = null;
    this.state.chaos = 0;
    this.state.history = [];
    this.state.players = [];
    this.renderChaos();
    this.renderHistory();
    document.getElementById('app').classList.remove('room-active');
    document.getElementById('view-room').classList.add('hidden');
    document.getElementById('view-lobby').classList.remove('hidden');
    document.getElementById('createRoomBtn').disabled = false;
    document.getElementById('joinRoomBtn').disabled = false;
    this.setStatus('');
    // 离开房间后刷新大厅角色卡（QA/过载等已更新）
    this.updateLobbyChar();
  },

  /** 绑定网络消息 */
  bindNetworkEvents() {
    // 先清理旧监听
    Network.off('roll_result');
    Network.off('chaos_cleared');
    Network.off('player_list');
    Network.off('room_closed');
    Network.off('disconnected');
    Network.off('error');

    Network.on('roll_result', (msg) => {
      if (msg.pending) {
        this.closeRollModal();
        this.animateDice(msg).then(() => {
          this.displayResult(msg);
          this.enterQAAdjustMode(msg);
        });
      } else {
        this.state.chaos = msg.totalChaos;
        this.closeRollModal();
        this.applyFinalRollResult(msg);
      }
    });

    Network.on('roll_pending', (msg) => {
      const resultEl = document.getElementById('rollResult');
      resultEl.textContent = `${msg.rolledBy} 正在调整骰面…`;
      resultEl.className = 'stat-value pending';
      document.getElementById('threeCount').textContent = '?';
      document.getElementById('rolledByStat').classList.add('visible');
      document.getElementById('rolledByName').textContent = msg.rolledBy;
    });

    Network.on('chaos_cleared', (msg) => {
      this.state.chaos = msg.totalChaos;
      this.renderChaos();
    });

    Network.on('chaos_updated', (msg) => {
      this.state.chaos = msg.totalChaos;
      this.renderChaos();
    });

    Network.on('overload_updated', (msg) => {
      if (msg.playerOverload) this.state.playerOverload = msg.playerOverload;
      // 同时用 auth 用户名存一份（大厅弹窗用）
      if (msg.targetUsername && msg.value !== undefined) {
        this.state.playerOverload[msg.targetUsername] = msg.value;
        // 存到本地角色数据
        if (msg.targetUsername === this.authState.username) {
          const local = Character.loadFromLocal();
          if (local) { local.overload = msg.value; Character.char = local; Character.saveToLocal(); }
        }
      }
      this.renderPlayerList();
    });

    Network.on('reward_updated', (msg) => {
      if (msg.playerRewards) this.state.playerRewards = msg.playerRewards;
      if (msg.targetUsername && msg.value !== undefined) {
        this.state.playerRewards[msg.targetUsername] = msg.value;
        if (msg.targetUsername === this.authState.username) {
          const local = Character.loadFromLocal();
          if (local) { local.reward = msg.value; Character.char = local; Character.saveToLocal(); }
        }
      }
      this.renderPlayerList();
    });

    Network.on('penalty_updated', (msg) => {
      if (msg.playerPenalties) this.state.playerPenalties = msg.playerPenalties;
      if (msg.targetUsername && msg.value !== undefined) {
        this.state.playerPenalties[msg.targetUsername] = msg.value;
        if (msg.targetUsername === this.authState.username) {
          const local = Character.loadFromLocal();
          if (local) { local.penalty = msg.value; Character.char = local; Character.saveToLocal(); }
        }
      }
      this.renderPlayerList();
    });

    Network.on('player_list', (msg) => {
      this.state.players = msg.players || [];
      if (msg.playerChars) this.state.playerChars = msg.playerChars;
      if (msg.playerOverload) this.state.playerOverload = msg.playerOverload;
      if (msg.playerRewards) this.state.playerRewards = msg.playerRewards;
      if (msg.playerPenalties) this.state.playerPenalties = msg.playerPenalties;
      this.renderPlayerList();
    });

    Network.on('room_created', (msg) => {
      if (msg.playerChars) this.state.playerChars = msg.playerChars;
    });

    Network.on('qa_updated', (msg) => {
      if (msg.playerChars) {
        this.state.playerChars = JSON.parse(JSON.stringify(msg.playerChars));
      }
      // 如果有自己的 QA 更新，同步到本地角色数据
      if (msg.target === Network.playerName && msg.qa) {
        const local = Character.loadFromLocal();
        if (local) {
          local.qa = { ...msg.qa };
          // 更新 QA total
          local.qaTotal = Object.values(msg.qa).reduce((s, v) => s + v, 0);
          Character.char = local;
          Character.saveToLocal();
        }
      }
      this.renderPlayerList();
      this.updateMyCharBar();
    });

    Network.on('room_closed', () => {
      alert('GM 已关闭房间');
      this.leaveRoom();
    });

    Network.on('reality_request', (msg) => {
      // GM端显示审批界面
      if (Network.role === 'gm') {
        this.showGMRealityPanel(msg);
      }
    });

    Network.on('reality_pending', () => {
      // 玩家端 - 可选提示
    });

    Network.on('reality_rejected', () => {
      this.closeRollModal();
      alert('GM 拒绝了你的改变现实请求');
    });

    Network.on('disconnected', () => {
      // 如果还显示在房间界面则提示
      if (!document.getElementById('view-room').classList.contains('hidden')) {
        alert('与服务器断开连接');
        this.leaveRoom();
      }
    });

    Network.on('extra_roll_result', (msg) => {
      this.applyExtraRollResult(msg);
    });
  },

  /** GM显示改变现实审批面板 */
  showGMRealityPanel(msg) {
    const player = msg.player;
    const desc = msg.description;
    const id = Date.now() + Math.random().toString(36).slice(2, 6);

    const container = document.getElementById('playerList');
    const options = ArcData.aptitudes.map(a =>
      `<option value="${a.name}">${a.name} — ${a.desc}</option>`
    ).join('');

    const card = document.createElement('div');
    card.className = 'gm-req-card';
    card.innerHTML = `
      <div class="req-player">${player} 申请改变现实</div>
      <div class="req-desc">${desc}</div>
      <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px;">选择QA主题：</label>
      <select class="gm-apt-select">${options}</select>
      <div class="gm-req-actions">
        <button class="btn btn-primary gm-approve-btn" style="background:var(--accent-green);">批准</button>
        <button class="btn btn-small gm-reject-btn">拒绝</button>
      </div>
    `;

    container.parentNode.insertBefore(card, container.nextSibling);

    card.querySelector('.gm-approve-btn').addEventListener('click', () => {
      const apt = card.querySelector('.gm-apt-select').value;
      Network.send({ type: 'reality_approve', player, aptitude: apt, description: desc });
      card.remove();
    });

    card.querySelector('.gm-reject-btn').addEventListener('click', () => {
      Network.send({ type: 'reality_reject', player });
      card.remove();
    });
  },

  /** 获取 WebSocket 地址 */
  getWsHost(role) {
    const wsPort = 8080;  // 和 HTTP 同端口
    const inputId = role === 'gm' ? 'serverIpCreate' : 'serverIpJoin';
    const ipInput = document.getElementById(inputId);
    let ip = ipInput ? ipInput.value.trim() : '';

    // 如果没填，自动检测
    if (!ip) {
      const loc = window.location;
      if (loc.hostname && loc.hostname !== '127.0.0.1' && loc.hostname !== 'localhost') {
        ip = loc.hostname;
      } else {
        ip = '127.0.0.1';
      }
    }

    // 持久化
    if (ipInput) {
      try { localStorage.setItem('ta_server_ip', ip); } catch(e) {}
    }

    return `ws://${ip}:${wsPort}`;
  },

  /** 获取当前可用的服务器IP */
  getCurrentServerIp() {
    // 优先取输入框的值
    const createInput = document.getElementById('serverIpCreate');
    const joinInput = document.getElementById('serverIpJoin');
    let ip = (createInput && createInput.value.trim()) || (joinInput && joinInput.value.trim());
    // 其次取保存的
    if (!ip) {
      try { ip = localStorage.getItem('ta_server_ip') || ''; } catch(e) {}
    }
    // 最后取页面URL
    if (!ip) {
      const loc = window.location;
      if (loc.hostname && loc.hostname !== '127.0.0.1' && loc.hostname !== 'localhost') {
        ip = loc.hostname;
      }
    }
    return ip || '127.0.0.1';
  },

  /** 自动检测 IP 并填入输入框 */
  async autoDetectIp() {
    const loc = window.location;
    let detected = '';

    // 1. 优先从 API 获取服务器真实 IP（浏览器版本走 HTTP）
    try {
      const protocol = loc.protocol === 'https:' ? 'https:' : 'http:';
      const resp = await fetch(`${protocol}//${loc.host}/api/server-info`);
      const data = await resp.json();
      if (data.ip && data.ip !== '127.0.0.1') {
        detected = data.ip;
      }
    } catch (e) {
      // API 不可用时（APK/离线等） fallback
    }

    // 2. 从页面 URL 提取
    if (!detected) {
      if (loc.hostname && loc.hostname !== '127.0.0.1' && loc.hostname !== 'localhost') {
        detected = loc.hostname;
      }
    }

    // 3. 尝试从 localStorage 恢复上次用的
    if (!detected) {
      try {
        const saved = localStorage.getItem('ta_server_ip');
        if (saved) detected = saved;
      } catch(e) {}
    }

    // 持久化 + 填入两个输入框
    if (detected) {
      try { localStorage.setItem('ta_server_ip', detected); } catch(e) {}
    }
    const createInput = document.getElementById('serverIpCreate');
    const joinInput = document.getElementById('serverIpJoin');
    if (createInput) createInput.value = detected;
    if (joinInput) joinInput.value = detected;
  },

  // ===== 骰子逻辑 =====

  /** 打开掷骰模式选择 */
  showRollModal() {
    if (this.state.isRolling) return;
    const body = document.getElementById('rollModalBody');
    body.innerHTML = `
      <div class="roll-mode-btn" id="rollModeAbility">
        <div>🔥 发动异常能力</div>
        <div class="roll-mode-desc">选择一个已获得的异常能力进行掷骰</div>
      </div>
      <div class="roll-mode-btn" id="rollModeReality">
        <div>🌍 请求改变现实</div>
        <div class="roll-mode-desc">构建因果链，向机构请求改变现实</div>
      </div>
    `;
    document.getElementById('rollModal').classList.remove('hidden');

    document.getElementById('rollModeAbility').addEventListener('click', () => this.showAbilityPicker());
    document.getElementById('rollModeReality').addEventListener('click', () => this.showRealityRequest());
  },

  closeRollModal() {
    document.getElementById('rollModal').classList.add('hidden');
  },

  /** 显示异常能力选择 */
  showAbilityPicker() {
    const body = document.getElementById('rollModalBody');
    const char = Character.loadFromLocal();
    if (!char || !char.anomaly) {
      body.innerHTML = `<p style="text-align:center;color:var(--text-muted);padding:20px;">还没有创建角色</p>
        <button class="btn btn-primary" onclick="App.closeRollModal()">返回</button>`;
      return;
    }

    const anomaly = ArcData.getAnomaly(char.anomaly);
    if (!anomaly) {
      this.closeRollModal();
      return;
    }

    const qa = char.qa || {};
    let html = `<p style="font-size:13px;color:var(--text-secondary);margin-bottom:10px;">选择要发动的异常能力：</p>`;

    anomaly.abilities.forEach((ab, i) => {
      const apt = ab.aptitude || '?';
      const qaVal = qa[apt] || 0;
      const overload = qaVal === 0 ? ' ⚠️ QA为0，自动+1过载' : '';
      html += `
        <div class="roll-ability-item" data-index="${i}">
          <div class="roll-ability-name">${ab.name}</div>
          <div class="roll-ability-desc">${ab.desc}</div>
          <div class="roll-ability-apt">掷【${apt}】 当前QA: ${qaVal}${overload}</div>
        </div>`;
    });

    html += `<button class="btn btn-small" onclick="App.closeRollModal()">← 返回</button>`;
    body.innerHTML = html;

    body.querySelectorAll('.roll-ability-item').forEach(el => {
      el.addEventListener('click', () => {
        const idx = parseInt(el.dataset.index);
        this.confirmAbilityRoll(idx);
      });
    });
  },

  /** 确认异常能力掷骰 */
  confirmAbilityRoll(index) {
    const char = Character.loadFromLocal();
    if (!char) return;
    const anomaly = ArcData.getAnomaly(char.anomaly);
    if (!anomaly || !anomaly.abilities[index]) return;

    const ability = anomaly.abilities[index];
    const apt = ability.aptitude || '?';
    const qa = char.qa || {};
    const qaVal = qa[apt] || 0;
    const hasQAOverload = qaVal === 0;
    const manualOverload = this.state.playerOverload[Network.playerName] || 0;
    const totalOverload = (hasQAOverload ? 1 : 0) + manualOverload;
    const warnParts = [];
    if (hasQAOverload) warnParts.push(apt + 'QA为0');
    if (manualOverload > 0) warnParts.push('手动+' + manualOverload);

    const body = document.getElementById('rollModalBody');
    body.innerHTML = `
      <div style="margin-bottom:12px">
        <div style="font-weight:700;font-size:15px;margin-bottom:4px;">${ability.name}</div>
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">${ability.desc}</div>
        <div style="font-size:13px;color:var(--accent-gold);font-weight:600;">掷【${apt}】 当前QA: ${qaVal} | 过载: ${manualOverload}</div>
      </div>
      ${hasQAOverload ? `<div class="roll-overload-warn">⚠️ ${apt}QA为0，自动+1过载</div>` : ''}
      ${manualOverload > 0 ? `<div class="roll-overload-warn">⚠️ 手动过载 ${manualOverload}</div>` : ''}
      <button class="btn btn-primary" id="confirmRollBtn">确认掷骰 6D4</button>
      <button class="btn btn-small" style="width:100%;margin-top:6px;" onclick="App.showAbilityPicker()">← 重新选择</button>
    `;

    document.getElementById('confirmRollBtn').addEventListener('click', () => {
      this.closeRollModal();
      this.sendRoll({ type: 'ability', ability: ability.name, aptitude: apt, overload: hasQAOverload ? 1 : 0 });
    });
  },

  /** 显示改变现实请求界面 */
  showRealityRequest() {
    const body = document.getElementById('rollModalBody');
    body.innerHTML = `
      <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">描述你想要达成的效果和因果链：</p>
      <textarea class="roll-reality-input" id="realityDesc" placeholder="例如：我想让前面拐角突然冒出一个人抢她的包，然后我可以抓住小偷..." maxlength="500"></textarea>
      <button class="btn btn-primary" id="sendRealityReqBtn">发送请求给GM</button>
      <button class="btn btn-small" style="width:100%;margin-top:6px;" onclick="App.closeRollModal()">取消</button>
    `;

    document.getElementById('sendRealityReqBtn').addEventListener('click', () => {
      const desc = document.getElementById('realityDesc').value.trim();
      if (!desc) return;
      this.closeRollModal();
      // 发送改变现实请求给GM
      Network.send({ type: 'reality_request', description: desc });
      // 显示等待提示
      this.showRollPending('已发送改变现实请求，等待GM确认...');
    });
  },

  /** 显示等待中 */
  showRollPending(msg) {
    const body = document.getElementById('rollModalBody');
    body.innerHTML = `
      <div class="roll-pending">
        <div class="spinner">⏳</div>
        <div>${msg}</div>
      </div>
      <button class="btn btn-small" style="width:100%;margin-top:10px;" onclick="App.closeRollModal()">取消</button>
    `;
    document.getElementById('rollModal').classList.remove('hidden');
  },

  /** 发送掷骰请求到服务器（含过载信息） */
  sendRoll(rollInfo) {
    if (this.state.isRolling) return;
    if (!Network.isConnected) return;

    this.state.isRolling = true;
    const btn = document.getElementById('rollBtn');
    btn.disabled = true;

    Network.send({ type: 'roll_dice', rollInfo });

    // 5秒超时恢复
    setTimeout(() => {
      if (this.state.isRolling) {
        this.state.isRolling = false;
        btn.disabled = false;
      }
    }, 5000);
  },

  /** 应用最终掷骰结果（非 pending） */
  async applyFinalRollResult(result) {
    // 动画
    await this.animateDice(result);

    // 显示结果
    this.displayResult(result);

    // 更新混沌
    this.renderChaos();

    // 记录历史
    const entry = Dice.makeHistoryEntry(result);
    entry.rolledBy = result.rolledBy;
    this.state.history.push(entry);
    this.renderHistory();

    // 显示投掷者和掷骰信息
    const stat = document.getElementById('rolledByStat');
    stat.classList.add('visible');
    const ri = result.rollInfo;
    let rollLabel = result.rolledBy;
    if (ri && ri.type === 'reality') {
      rollLabel += ' · 改变现实';
    } else if (ri && ri.type === 'ability') {
      rollLabel += ' · ' + (ri.ability || '异常能力');
      if (result.qaSpent && Object.keys(result.qaSpent).length > 0) {
        const qaStr = Object.entries(result.qaSpent)
          .map(([k, v]) => `${k}: -${v}`).join(' ');
        rollLabel += ` | QA: ${qaStr}`;
      }
    }
    document.getElementById('rolledByName').textContent = rollLabel;

    // 解锁
    this.state.isRolling = false;
    const rollBtn = document.getElementById('rollBtn');
    rollBtn.disabled = false;
    rollBtn.innerHTML = '<span class="btn-dice-icon">▼</span><span>投掷 6D4</span>';

    // 三重升华弹窗 — 只给骰出的人看
    if (result.isTriscendence) {
      const isRoller = (result.rolledBy === 'GM' && Network.role === 'gm') ||
                       (result.rolledBy === Network.playerName);
      if (isRoller) {
        setTimeout(() => this.showTriscendence(result), 500);
      }
    }
  },

  /** 清空混沌 */
  clearChaos() {
    if (Network.role !== 'gm') return;
    if (this.state.chaos === 0) return;
    Network.clearChaos();
    if (navigator.vibrate) navigator.vibrate(10);
  },

  /** GM调整混沌 */
  adjustChaos(delta) {
    if (Network.role !== 'gm') return;
    Network.send({ type: 'update_chaos', delta });
  },

  /** GM编辑玩家过载 */
  editPlayerOverload(playerName, delta) {
    const current = this.state.playerOverload[playerName] || 0;
    const newVal = Math.max(0, Math.min(9, current + delta));
    if (newVal === current) return;
    this.state.playerOverload[playerName] = newVal;
    // 立即更新弹窗中过载行的数值
    const detailBody = document.getElementById('charDetailBody');
    if (detailBody) {
      const rows = detailBody.querySelectorAll('.qa-detail-row');
      // 过载是倒数第三行（过载、奖赏、处分）
      const row = rows[rows.length - 3];
      if (row) {
        const valEl = row.querySelector('.qa-detail-val');
        const fillEl = row.querySelector('.qa-detail-fill');
        if (valEl) valEl.textContent = newVal;
        if (fillEl) fillEl.style.width = Math.min(100, (newVal / 5) * 100) + '%';
      }
    }
    Network.send({ type: 'update_overload', target: playerName, value: newVal, username: this.authState.username || '' });
  },

  /** GM编辑玩家奖赏 */
  editPlayerReward(playerName, delta) {
    if (Network.role !== 'gm') return;
    Network.send({ type: 'update_reward', target: playerName, delta, username: this.authState.username || '' });
    // 立即更新本地
    const cur = this.state.playerRewards[playerName] || 0;
    const newVal = Math.max(0, cur + delta);
    this.state.playerRewards[playerName] = newVal;
    const detailBody = document.getElementById('charDetailBody');
    if (detailBody) {
      const rows = detailBody.querySelectorAll('.qa-detail-row');
      const row = rows[rows.length - 2]; // 倒数第二行是奖赏
      if (row) {
        const valEl = row.querySelector('.qa-detail-val');
        const fillEl = row.querySelector('.qa-detail-fill');
        if (valEl) valEl.textContent = newVal;
        if (fillEl) fillEl.style.width = Math.min(100, (newVal / 5) * 100) + '%';
      }
    }
  },

  /** GM编辑玩家处分 */
  editPlayerPenalty(playerName, delta) {
    if (Network.role !== 'gm') return;
    Network.send({ type: 'update_penalty', target: playerName, delta, username: this.authState.username || '' });
    const cur = this.state.playerPenalties[playerName] || 0;
    const newVal = Math.max(0, cur + delta);
    this.state.playerPenalties[playerName] = newVal;
    const detailBody = document.getElementById('charDetailBody');
    if (detailBody) {
      const rows = detailBody.querySelectorAll('.qa-detail-row');
      const row = rows[rows.length - 1]; // 最后一行是处分
      if (row) {
        const valEl = row.querySelector('.qa-detail-val');
        const fillEl = row.querySelector('.qa-detail-fill');
        if (valEl) valEl.textContent = newVal;
        if (fillEl) fillEl.style.width = Math.min(100, (newVal / 5) * 100) + '%';
      }
    }
  },

  /** 骰子动画 */
  async animateDice(result) {
    const diceEls = document.querySelectorAll('.die');

    diceEls.forEach(el => {
      el.classList.remove('is-three', 'triscendence', 'rolling');
    });

    diceEls.forEach(el => {
      el.classList.add('rolling');
    });

    await this.sleep(500);

    diceEls.forEach((el, i) => {
      const val = result.results[i];
      const valueEl = el.querySelector('.die-value');
      valueEl.textContent = val;
      el.classList.remove('rolling');
    });

    diceEls.forEach((el, i) => {
      if (result.results[i] === 3) {
        if (result.isTriscendence) {
          el.classList.add('triscendence');
        } else {
          el.classList.add('is-three');
        }
      }
    });
  },

  /** 显示结果 */
  displayResult(result) {
    const threeCountEl = document.getElementById('threeCount');
    const resultEl = document.getElementById('rollResult');

    threeCountEl.textContent = result.threeCount;
    threeCountEl.className = 'stat-value';

    resultEl.className = 'stat-value';

    if (result.isTriscendence) {
      resultEl.textContent = '✦ 三重升华 ✦';
      resultEl.className = 'stat-value triscendence';
      threeCountEl.className = 'stat-value triscendence';
    } else if (result.success) {
      let text = '成功';
      if (result.overloadApplied) text += ` (过载-${result.overloadApplied})`;
      resultEl.textContent = text;
      resultEl.className = 'stat-value success';
      threeCountEl.className = 'stat-value success';
    } else {
      let text = '失败';
      if (result.overloadApplied) text += ` (过载-${result.overloadApplied})`;
      resultEl.textContent = text;
      resultEl.className = 'stat-value failure';
      threeCountEl.className = 'stat-value failure';
    }
  },

  // ===== 混沌 & 玩家列表 & 历史 =====

  renderChaos() {
    const chaosValueEl = document.getElementById('chaosValue');
    const chaosBars = document.getElementById('chaosBars');
    if (!chaosValueEl || !chaosBars) return;

    chaosValueEl.textContent = this.state.chaos;

    const perBar = 30;
    const totalBars = Math.max(1, Math.ceil(this.state.chaos / perBar));

    let html = '';
    for (let b = 0; b < totalBars; b++) {
      const filled = Math.min(perBar, Math.max(0, this.state.chaos - b * perBar));
      const pct = (filled / perBar) * 100;

      html += `
        <div class="chaos-bar-row">
          <div class="chaos-bar-container">
            <div class="chaos-bar" style="width: ${pct}%"></div>
          </div>
          <span class="chaos-bar-label">${(b + 1) * perBar}</span>
        </div>
      `;
    }
    chaosBars.innerHTML = html;

    chaosValueEl.className = 'chaos-value' + (this.state.chaos >= 15 ? ' high' : '');
  },

  renderPlayerList() {
    const el = document.getElementById('playerList');
    let chips = '<span class="player-chip gm-chip">GM</span>';
    this.state.players.forEach(name => {
      const charChip = this.getCharChip(name);
      chips += `<span class="player-chip player-chip-clickable" data-player="${this.escapeHtml(name)}">${this.escapeHtml(name)}${charChip}</span>`;
    });
    el.innerHTML = chips;

    // 点击玩家芯片查看角色详情
    el.querySelectorAll('.player-chip-clickable').forEach(chip => {
      chip.addEventListener('click', () => {
        const name = chip.dataset.player;
        this.showCharDetail(name);
      });
    });
  },

  /** 更新我的角色栏 */
  updateMyCharBar() {
    const summary = document.getElementById('myCharSummary');
    const localChar = Character.loadFromLocal();
    if (localChar && localChar.anomaly) {
      // 优先用服务器数据（更新过的QA）
      const serverData = this.state.playerChars && this.state.playerChars[Network.playerName];
      const qa = serverData ? serverData.qa : localChar.qa;
      const a = ArcData.getAnomaly(localChar.anomaly);
      const c = ArcData.getCompetency(localChar.competency);
      const parts = [];
      if (a) parts.push(a.name);
      if (c) parts.push(c.name);
      // 显示QA概况
      if (qa) {
        const total = Object.values(qa).reduce((s, v) => s + v, 0);
        parts.push(`QA:${total}`);
      }
      summary.textContent = parts.join(' · ') || '已有角色';
      summary.className = 'my-char-summary has-char';
    } else {
      summary.textContent = '未创建';
      summary.className = 'my-char-summary';
    }
  },

  /** 获取玩家的角色信息标签 */
  getCharChip(playerName) {
    if (this.state.playerChars && this.state.playerChars[playerName]) {
      const c = this.state.playerChars[playerName];
      if (c.competency) {
        const name = ArcData.getCompetency(c.competency);
        return `<span class="char-chip">${name ? name.name : c.competency}</span>`;
      }
    }
    return '';
  },

  /** 显示角色详情弹窗 */
  showCharDetail(playerName) {
    const isGm = Network.role === 'gm';
    let charData = this.state.playerChars && this.state.playerChars[playerName];
    // 如果服务器/房间没有数据，看本地自己的角色
    if (!charData && playerName === (this.authState.username || Network.playerName)) {
      const local = Character.loadFromLocal();
      if (local) charData = { anomaly: local.anomaly, reality: local.reality, competency: local.competency, qa: local.qa, relationships: local.relationships || [] };
    }
    if (!charData) return;

    const a = ArcData.getAnomaly(charData.anomaly);
    const r = ArcData.getReality(charData.reality);
    const c = ArcData.getCompetency(charData.competency);

    // 从角色数据或房间状态获取过载/奖赏/处分
    const savedChar = Character.loadFromLocal();
    const getVal = (roomDict, charField) => {
      // 房间状态优先（房间内用 player name 查）
      const roomVal = roomDict[playerName];
      if (roomVal !== undefined) return roomVal;
      // 回退到角色本地数据
      if (savedChar && savedChar[charField] !== undefined) return savedChar[charField];
      // 回退到服务器角色列表
      const serverChar = this.authState.characters.find(c => c.id === savedChar?.id);
      if (serverChar && serverChar[charField] !== undefined) return serverChar[charField];
      return 0;
    };
    const overloadVal = getVal(this.state.playerOverload, 'overload');
    const rewardVal = getVal(this.state.playerRewards, 'reward');
    const penaltyVal = getVal(this.state.playerPenalties, 'penalty');

    document.getElementById('charDetailName').textContent = playerName;

    let bodyHtml = '';

    // ARC
    bodyHtml += `<div class="char-detail-section">
      <h3>ARC</h3>
      <div class="char-detail-arc">
        <span class="arc-a">${a ? a.name : charData.anomaly}</span>
        <span class="arc-r">${r ? r.name : charData.reality}</span>
        <span class="arc-c">${c ? c.name : charData.competency}</span>
      </div>
    </div>`;

    // QA
    const qa = charData.qa || {};
    bodyHtml += `<div class="char-detail-section">
      <h3>资质保证 (QA)</h3>
      <div class="qa-detail-grid" id="qaDetailGrid">`;

    ArcData.aptitudes.forEach(apt => {
      const val = qa[apt.name] || 0;
      const pct = Math.min(100, (val / 5) * 100);
      bodyHtml += `
        <div class="qa-detail-row" data-apt="${apt.name}">
          <div class="qa-detail-label">${apt.name}</div>
          <div class="qa-detail-track">
            <div class="qa-detail-fill" style="width: ${pct}%"></div>
          </div>
          <div class="qa-detail-controls">
            ${isGm ? `<button class="qa-detail-btn qa-edit-minus" data-player="${this.escapeHtml(playerName)}" data-apt="${apt.name}">−</button>` : ''}
            <span class="qa-detail-val">${val}</span>
            ${isGm ? `<button class="qa-detail-btn qa-edit-plus" data-player="${this.escapeHtml(playerName)}" data-apt="${apt.name}">+</button>` : ''}
          </div>
        </div>`;
    });
    bodyHtml += `</div></div>`;

    // 过载
    bodyHtml += `<div class="char-detail-section">
      <h3>过载</h3>
      <div class="qa-detail-row">
        <div class="qa-detail-label">过载</div>
        <div class="qa-detail-track">
          <div class="qa-detail-fill" style="width:${Math.min(100,(overloadVal/5)*100)}%;background:linear-gradient(90deg,var(--chaos-color),var(--accent-red));"></div>
        </div>
        <div class="qa-detail-controls">
          ${isGm?'<button class="qa-detail-btn overload-minus">−</button>':''}
          <span class="qa-detail-val" style="color:var(--chaos-color);">${overloadVal}</span>
          ${isGm?'<button class="qa-detail-btn overload-plus">+</button>':''}
        </div>
      </div>
    </div>`;

    // 奖赏
    bodyHtml += `<div class="char-detail-section">
      <h3>奖赏</h3>
      <div class="qa-detail-row">
        <div class="qa-detail-label">奖赏</div>
        <div class="qa-detail-track">
          <div class="qa-detail-fill" style="width:${Math.min(100,(rewardVal/5)*100)}%;background:linear-gradient(90deg,var(--accent-green),var(--accent-gold));"></div>
        </div>
        <div class="qa-detail-controls">
          ${isGm?'<button class="qa-detail-btn reward-minus">−</button>':''}
          <span class="qa-detail-val" style="color:var(--accent-green);">${rewardVal}</span>
          ${isGm?'<button class="qa-detail-btn reward-plus">+</button>':''}
        </div>
      </div>
    </div>`;

    // 处分
    bodyHtml += `<div class="char-detail-section">
      <h3>处分</h3>
      <div class="qa-detail-row">
        <div class="qa-detail-label">处分</div>
        <div class="qa-detail-track">
          <div class="qa-detail-fill" style="width:${Math.min(100,(penaltyVal/5)*100)}%;background:linear-gradient(90deg,var(--accent-red),#9b59b6);"></div>
        </div>
        <div class="qa-detail-controls">
          ${isGm?'<button class="qa-detail-btn penalty-minus">−</button>':''}
          <span class="qa-detail-val" style="color:#9b59b6;">${penaltyVal}</span>
          ${isGm?'<button class="qa-detail-btn penalty-plus">+</button>':''}
        </div>
      </div>
    </div>`;

    // 关系矩阵（6 个关系槽：前 3 带现实引导，后 3 自由）
    const realityId = charData.reality;
    const realityData = ArcData.getReality(realityId);
    const relQuestions = realityData ? realityData.questions : [];
    const rels = charData.relationships || savedChar?.relationships || [];
    const traits = ArcData.relationshipTraits || [];
    const totalRels = 6;

    const makeRelCard = (i) => {
      const r = rels[i] || { name: '', connection: 0, notes: '', trait: '' };
      const q = i < 3 ? relQuestions[i] : null;
      const dots = Array.from({length: 9}, (_, d) => d + 1).map(d =>
        `<span class="rel-dot${d <= r.connection ? ' filled' : ''}" data-idx="${i}" data-val="${d}"></span>`
      ).join('');
      const traitOptions = `<option value="">无特质</option>${traits.map(t =>
        `<option value="${t.id}"${r.trait === t.id ? ' selected' : ''}>${t.name} — ${t.desc}</option>`
      ).join('')}`;
      return `<div class="rel-card" data-idx="${i}">
        <div class="rel-card-header">
          <span class="rel-q-label">${q ? q.q : `关系 ${i+1}`}</span>
          <span class="rel-conn-badge">${r.connection}/9</span>
        </div>
        <div class="rel-row">
          <input class="rel-name" value="${this.escapeHtml(r.name)}" placeholder="${q ? '填写具体的人/对象…' : '姓名'}" data-idx="${i}">
          <input class="rel-notes" value="${this.escapeHtml(r.notes)}" placeholder="补充…" data-idx="${i}">
        </div>
        <div class="rel-dots-row">
          <span class="rel-dots-label">连结</span>
          <div class="rel-dots">${dots}</div>
        </div>
        <div class="rel-trait-row">
          <span class="rel-trait-label">特质</span>
          <select class="rel-trait-select" data-idx="${i}">${traitOptions}</select>
        </div>
        ${q ? `<div class="rel-example">${this.escapeHtml(q.example)}</div>` : ''}
      </div>`;
    };

    bodyHtml += `<div class="char-detail-section">
      <h3>关系矩阵</h3>
      <p class="rel-desc">6 段人际关系，点击圆点设置连结（上限 9），选择特质获得任务加成。</p>
      <div class="rel-grid" id="relGrid">
        ${Array.from({length: totalRels}, (_, i) => makeRelCard(i)).join('')}
      </div>
    </div>`;

    document.getElementById('charDetailBody').innerHTML = bodyHtml;

    // 绑定关系编辑
    const relGrid = document.getElementById('relGrid');
    if (relGrid && (isGm || playerName === (this.authState.username || Network.playerName))) {
      const collectRelationships = () => {
        const newRels = [];
        for (let i = 0; i < 6; i++) {
          const nameEl = relGrid.querySelector(`.rel-name[data-idx="${i}"]`);
          const notesEl = relGrid.querySelector(`.rel-notes[data-idx="${i}"]`);
          const dots = relGrid.querySelectorAll(`.rel-dot.filled[data-idx="${i}"]`);
          const traitEl = relGrid.querySelector(`.rel-trait-select[data-idx="${i}"]`);
          newRels.push({
            name: nameEl ? nameEl.value : '',
            connection: dots.length,
            notes: notesEl ? notesEl.value : '',
            trait: traitEl ? traitEl.value : '',
          });
        }
        return newRels;
      };
      const saveRelationships = () => {
        const newRels = collectRelationships();
        const local = Character.loadFromLocal();
        if (local) {
          local.relationships = newRels;
          Character.char = local;
          Character.saveToLocal();
        }
        if (this.authState.username && local?.id) {
          this.updateCharacterToServer({ ...local, relationships: newRels });
        }
      };
      relGrid.querySelectorAll('.rel-name, .rel-notes, .rel-trait-select').forEach(el => {
        el.addEventListener('change', saveRelationships);
      });
      relGrid.querySelectorAll('.rel-dot').forEach(dot => {
        dot.addEventListener('click', () => {
          const idx = parseInt(dot.dataset.idx);
          const val = parseInt(dot.dataset.val);
          const currentDots = relGrid.querySelectorAll(`.rel-dot.filled[data-idx="${idx}"]`);
          const currentVal = currentDots.length;
          relGrid.querySelectorAll(`.rel-dot[data-idx="${idx}"]`).forEach(d => {
            d.classList.toggle('filled', parseInt(d.dataset.val) <= (currentVal === val ? val - 1 : val));
          });
          saveRelationships();
        });
      });
    }

    // 绑定QA编辑 + 过载编辑
    if (isGm) {
      const body = document.getElementById('charDetailBody');
      body.onclick = (e) => {
        const qaBtn = e.target.closest('.qa-edit-plus, .qa-edit-minus');
        if (qaBtn) {
          const apt = qaBtn.dataset.apt;
          const delta = qaBtn.classList.contains('qa-edit-plus') ? 1 : -1;
          this.editPlayerQA(playerName, apt, delta);
          return;
        }
        const olBtn = e.target.closest('.overload-plus, .overload-minus');
        if (olBtn) {
          const delta = olBtn.classList.contains('overload-plus') ? 1 : -1;
          this.editPlayerOverload(playerName, delta);
        }
        const rwBtn = e.target.closest('.reward-plus, .reward-minus');
        if (rwBtn) {
          const delta = rwBtn.classList.contains('reward-plus') ? 1 : -1;
          this.editPlayerReward(playerName, delta);
        }
        const peBtn = e.target.closest('.penalty-plus, .penalty-minus');
        if (peBtn) {
          const delta = peBtn.classList.contains('penalty-plus') ? 1 : -1;
          this.editPlayerPenalty(playerName, delta);
        }
      };
    }

    document.getElementById('charDetailOverlay').classList.remove('hidden');
  },

  /** 关闭角色详情 */
  closeCharDetail() {
    document.getElementById('charDetailOverlay').classList.add('hidden');
  },

  /** GM编辑玩家QA */
  editPlayerQA(playerName, aptName, delta) {
    const charData = this.state.playerChars && this.state.playerChars[playerName];
    if (!charData || !charData.qa) return;
    const current = charData.qa[aptName] || 0;
    const newVal = Math.max(0, Math.min(9, current + delta));
    if (newVal === current) return;

    // 立即更新本地
    charData.qa[aptName] = newVal;
    this.renderPlayerList();
    // 立即更新弹窗中的数值（不重绘）
    const overlay = document.getElementById('charDetailOverlay');
    if (!overlay.classList.contains('hidden')) {
      const row = document.querySelector(`.qa-detail-row[data-apt="${aptName}"]`);
      if (row) {
        const valEl = row.querySelector('.qa-detail-val');
        const fillEl = row.querySelector('.qa-detail-fill');
        if (valEl) valEl.textContent = newVal;
        if (fillEl) fillEl.style.width = Math.min(100, (newVal / 5) * 100) + '%';
      }
    }
    // 发送到服务器同步
    Network.send({ type: 'update_qa', target: playerName, qa: { ...charData.qa } });
  },

  renderHistory() {
    const list = document.getElementById('historyList');
    if (!list) return;

    if (this.state.history.length === 0) {
      list.innerHTML = '<div class="history-empty">还没有投掷记录</div>';
      return;
    }

    const items = [...this.state.history].reverse();

    list.innerHTML = items.map(entry => {
      const diceHtml = entry.results.map(v =>
        `<span class="history-die${v === 3 ? ' is-three' : ''}">${v}</span>`
      ).join('');

      let statusText, statusClass;
      if (entry.isTriscendence) {
        statusText = '三重升华';
        statusClass = 'is-triscendence';
      } else if (entry.success) {
        statusText = '成功';
        statusClass = 'is-success';
      } else {
        statusText = '失败';
        statusClass = 'is-failure';
      }

      const by = entry.rolledBy ? `<div style="font-size:10px;color:var(--text-muted)">${this.escapeHtml(entry.rolledBy)}</div>` : '';

      return `
        <div class="history-item">
          <div class="history-dice">${diceHtml}</div>
          <div class="history-info">
            <div class="${statusClass}">${statusText}</div>
            <div class="chaos-amt">+${entry.chaos || 0}混沌</div>
            ${by}
            <div>${entry.time}</div>
          </div>
        </div>
      `;
    }).join('');
  },

  clearHistory() {
    this.state.history = [];
    this.renderHistory();
  },

  /** 应急解锁 */
  forceUnlock() {
    this.state.isRolling = false;
    document.getElementById('rollBtn').disabled = false;
  },

  // ===== 三重升华弹窗 =====

  /** 显示可交互的三重升华弹窗 */
  showTriscendence(result) {
    const roller = result.rolledBy || '未知';
    const overlay = document.createElement('div');
    overlay.className = 'triscendence-overlay';
    overlay.innerHTML = `
      <div class="triscendence-card">
        <h2>✦ 三重升华 ✦</h2>
        <p>${this.escapeHtml(roller)} 完美引导了机构的力量！选择一项效果：</p>
        <div class="triscendence-effects" id="tsEffects">
          <div id="tsEffectsList">
            <div class="triscendence-effect clickable" data-effect="1">
              <div class="effect-name">全员协力</div>
              <div class="effect-desc">点击宣布全员协力发动</div>
            </div>
            <div class="triscendence-effect clickable" data-effect="2">
              <div class="effect-name">稍后重议</div>
              <div class="effect-desc">补充任意3点已花费的资质保证</div>
            </div>
            <div class="triscendence-effect clickable" data-effect="3">
              <div class="effect-name">此刻之星</div>
              <div class="effect-desc">获得3次嘉奖</div>
            </div>
          </div>
          <div id="tsQARestore" class="hidden"></div>
        </div>
        <button class="btn" id="tsCloseBtn">关闭</button>
      </div>
    `;
    document.body.appendChild(overlay);

    // 记录已使用的效果
    const used = new Set();

    const closePopup = () => overlay.remove();

    const bindEffects = () => {
      const list = document.getElementById('tsEffectsList');
      list.querySelector('[data-effect="1"]').addEventListener('click', function () {
        if (used.has('1')) return;
        used.add('1');
        App.showToast('✦ 全员协力，效果已实现！');
        closePopup();
      });
      list.querySelector('[data-effect="2"]').addEventListener('click', function () {
        if (used.has('2')) return;
        used.add('2');
        App.showQARestoreUI(roller, closePopup);
      });
      list.querySelector('[data-effect="3"]').addEventListener('click', function () {
        if (used.has('3')) return;
        used.add('3');
        App.grantRewards(roller, closePopup);
      });
    };
    bindEffects();

    overlay.querySelector('#tsCloseBtn').addEventListener('click', closePopup);
  },

  /** 稍后重议 — QA 补充界面 */
  showQARestoreUI(roller, closePopup) {
    const charData = this.state.playerChars && this.state.playerChars[roller];
    if (!charData || !charData.qa) {
      this.showToast('该玩家没有QA数据');
      return;
    }
    const qa = { ...charData.qa };
    let remaining = 3;
    const additions = {};
    const list = document.getElementById('tsEffectsList');
    const qaPanel = document.getElementById('tsQARestore');
    list.classList.add('hidden');
    qaPanel.classList.remove('hidden');

    let html = '<div class="ts-qa-grid">';
    ArcData.aptitudes.forEach(apt => {
      const current = qa[apt.name] || 0;
      additions[apt.name] = 0;
      html += `
        <div class="ts-qa-row" data-apt="${apt.name}">
          <span class="ts-qa-label">${apt.name}</span>
          <span class="ts-qa-cur">${current}</span>
          <button class="ts-qa-btn ts-qa-minus" disabled>−</button>
          <span class="ts-qa-add"></span>
          <button class="ts-qa-btn ts-qa-plus">+</button>
        </div>`;
    });
    html += `</div>
      <div class="ts-qa-footer">
        <span class="ts-qa-remain" id="tsQaRemain">剩余点数: 3</span>
        <div style="display:flex;gap:8px;margin-top:8px;">
          <button class="btn btn-primary" id="tsQaConfirm" disabled>✓ 确认补充</button>
          <button class="btn btn-small" id="tsQaCancel">← 返回</button>
        </div>
      </div>`;
    qaPanel.innerHTML = html;

    const updateDisplay = () => {
      qaPanel.querySelectorAll('.ts-qa-row').forEach(row => {
        const apt = row.dataset.apt;
        const add = additions[apt] || 0;
        row.querySelector('.ts-qa-cur').textContent = (qa[apt] || 0) + add;
        row.querySelector('.ts-qa-add').textContent = add > 0 ? `+${add}` : '';
        row.querySelector('.ts-qa-minus').disabled = add <= 0;
      });
      document.getElementById('tsQaRemain').textContent = `剩余点数: ${remaining}`;
      document.getElementById('tsQaConfirm').disabled = remaining > 0;
    };

    qaPanel.querySelectorAll('.ts-qa-plus').forEach(btn => {
      btn.addEventListener('click', () => {
        if (remaining <= 0) return;
        const row = btn.closest('.ts-qa-row');
        additions[row.dataset.apt] = (additions[row.dataset.apt] || 0) + 1;
        remaining--;
        updateDisplay();
      });
    });
    qaPanel.querySelectorAll('.ts-qa-minus').forEach(btn => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.ts-qa-row');
        const apt = row.dataset.apt;
        if (additions[apt] <= 0) return;
        additions[apt]--;
        remaining++;
        updateDisplay();
      });
    });

    document.getElementById('tsQaConfirm').addEventListener('click', () => {
      const newQa = {};
      ArcData.aptitudes.forEach(a => {
        newQa[a.name] = (qa[a.name] || 0) + (additions[a.name] || 0);
      });
      Network.send({ type: 'ts_restore_qa', target: roller, qa: newQa });
      this.showToast('✅ QA 已补充！');
      closePopup();
    });
    document.getElementById('tsQaCancel').addEventListener('click', () => {
      list.classList.remove('hidden');
      qaPanel.classList.add('hidden');
    });
  },

  /** 此刻之星 — 奖励 3 奖赏 */
  grantRewards(roller, closePopup) {
    Network.send({ type: 'ts_grant_reward', target: roller, delta: 3 });
    this.state.playerRewards[roller] = (this.state.playerRewards[roller] || 0) + 3;
    this.showToast(`🎉 ${roller} 获得3奖赏！`);
    closePopup();
  },

  /** 浮动提示 */
  showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, 2200);
  },

  // ===== 工具 =====

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  },

  // ===== QA 骰面调整系统 =====

  qaState: null,

  /** 初始化 QA 调整系统 */
  initQAAdjustMode() {
    this.qaState = { active: false, result: null, qaSpent: {}, adjustedResults: null };
    this._onDieClick = (e) => {
      const die = e.currentTarget;
      const index = parseInt(die.dataset.index);
      this.showQADiePicker(index);
    };
  },

  /** 进入 QA 调整模式 */
  enterQAAdjustMode(result) {
    this.qaState.active = true;
    this.qaState.result = result;
    this.qaState.qaSpent = {};
    this.qaState.adjustedResults = null;

    // 骰子可点击
    document.querySelectorAll('.die').forEach(el => {
      el.classList.add('clickable');
      el.addEventListener('click', this._onDieClick);
    });

    // 显示 QA 面板
    document.getElementById('qaAdjustPanel').classList.remove('hidden');
    this.renderQAAdjustPanel();

    // 切换按钮
    document.getElementById('rollBtn').classList.add('hidden');
    document.getElementById('confirmQABtn').classList.remove('hidden');

    // 结果面板提示
    document.getElementById('rollResult').textContent = '调整骰面中…';
    document.getElementById('rollResult').className = 'stat-value pending';
  },

  /** 退出 QA 调整模式 */
  exitQAAdjustMode() {
    if (!this.qaState || !this.qaState.active) return;
    this.qaState.active = false;
    this.qaState.result = null;
    this.qaState.qaSpent = {};
    this.qaState.adjustedResults = null;

    // 骰子不可点击
    document.querySelectorAll('.die').forEach(el => {
      el.classList.remove('clickable');
      el.removeEventListener('click', this._onDieClick);
    });

    // 隐藏 QA 面板
    document.getElementById('qaAdjustPanel').classList.add('hidden');

    // 恢复按钮
    document.getElementById('rollBtn').classList.remove('hidden');
    document.getElementById('confirmQABtn').classList.add('hidden');
  },

  /** 渲染 QA 池面板 */
  renderQAAdjustPanel() {
    const grid = document.getElementById('qaAptGrid');
    const charData = this.state.playerChars && this.state.playerChars[Network.playerName];
    const qa = charData ? { ...charData.qa } : {};
    const spent = this.qaState.qaSpent || {};

    let html = '';
    ArcData.aptitudes.forEach(apt => {
      const total = qa[apt.name] || 0;
      const used = spent[apt.name] || 0;
      const remaining = total - used;
      html += `
        <div class="qa-apt-item ${remaining <= 0 ? 'qa-apt-empty' : ''}">
          <span class="qa-apt-name">${apt.name}</span>
          <span class="qa-apt-val">${used > 0 ? `${remaining} (-${used})` : remaining}</span>
        </div>`;
    });
    grid.innerHTML = html;
    this.updateQAAdjustPreview();
  },

  /** 更新 QA 调整预览 */
  updateQAAdjustPreview() {
    const preview = document.getElementById('qaAdjustPreview');
    const s = this.qaState;
    if (!preview || !s || !s.active) return;
    const results = s.adjustedResults || (s.result ? s.result.results : null);
    if (!results) { preview.textContent = ''; return; }
    const threeCount = results.filter(r => r === 3).length;
    const chaos = 6 - threeCount;
    const isTriscendence = s.result ? s.result.isTriscendence : false;
    const effectiveChaos = (isTriscendence || threeCount === 3) ? 0 : chaos;
    const success = threeCount >= 1;
    const status = isTriscendence ? '✦ 三重升华' : (success ? `成功 (${threeCount}个3)` : '失败');
    preview.textContent = `当前: ${threeCount}个3 · ${status} · 混沌+${effectiveChaos}`;
  },

  /** 骰子点击处理（绑定到每个 .die） */
  _onDieClick: null,

  /** 显示骰子调整弹窗 */
  showQADiePicker(index) {
    if (!this.qaState || !this.qaState.active) return;
    const result = this.qaState.result;
    if (!result) return;

    const currentVal = (this.qaState.adjustedResults || result.results)[index];
    document.getElementById('qaDieTitle').textContent = `骰子 #${index + 1} (当前: ${currentVal})`;

    const body = document.getElementById('qaDieBody');

    // 目标值按钮
    let valBtns = '';
    for (let v = 1; v <= 4; v++) {
      valBtns += `<button class="qa-die-val-btn${v === 3 ? ' selected' : ''}" data-value="${v}">${v}</button>`;
    }

    // aptitude 选择
    const charData = this.state.playerChars && this.state.playerChars[Network.playerName];
    const qa = charData ? { ...charData.qa } : {};
    const spent = this.qaState.qaSpent || {};
    for (const [apt, c] of Object.entries(spent)) {
      if (qa[apt] !== undefined) qa[apt] -= c;
    }

    let aptBtns = '';
    ArcData.aptitudes.forEach(apt => {
      const remaining = qa[apt.name] || 0;
      aptBtns += `<button class="qa-die-apt-btn${remaining <= 0 ? '' : ''}" data-apt="${apt.name}" ${remaining <= 0 ? 'disabled' : ''}>${apt.name} ${remaining <= 0 ? '(无)' : remaining}</button>`;
    });

    body.innerHTML = `
      <div class="qa-die-section">
        <div class="qa-die-label">改成：</div>
        <div class="qa-die-vals" id="qaDieVals">${valBtns}</div>
      </div>
      <div class="qa-die-section">
        <div class="qa-die-label">消耗 1 QA（选择一项）：</div>
        <div class="qa-die-apts" id="qaDieApts">${aptBtns}</div>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="btn btn-primary" id="qaDieApplyBtn">✓ 确认调整</button>
        <button class="btn btn-small" id="qaDieCancelBtn">取消</button>
      </div>
    `;

    let selectedValue = 3;
    let selectedApt = null;

    body.querySelectorAll('.qa-die-val-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('.qa-die-val-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        selectedValue = parseInt(btn.dataset.value);
      });
    });

    body.querySelectorAll('.qa-die-apt-btn:not([disabled])').forEach(btn => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('.qa-die-apt-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        selectedApt = btn.dataset.apt;
      });
    });

    document.getElementById('qaDieApplyBtn').addEventListener('click', () => {
      if (selectedApt === null) return;
      this.applyQADieChange(index, selectedValue, selectedApt);
      this.closeQADiePicker();
    });

    document.getElementById('qaDieCancelBtn').addEventListener('click', () => this.closeQADiePicker());

    document.getElementById('qaDieOverlay').classList.remove('hidden');
  },

  /** 关闭骰子调整弹窗 */
  closeQADiePicker() {
    document.getElementById('qaDieOverlay').classList.add('hidden');
  },

  /** 应用骰面修改 */
  applyQADieChange(index, newValue, aptName) {
    if (!this.qaState || !this.qaState.active) return;
    const s = this.qaState;
    const result = s.result;
    if (!result) return;

    // 更新骰子数组
    const currentResults = s.adjustedResults ? [...s.adjustedResults] : [...result.results];
    currentResults[index] = newValue;
    s.adjustedResults = currentResults;

    // 记录 QA 消耗
    s.qaSpent[aptName] = (s.qaSpent[aptName] || 0) + 1;

    // 更新骰子显示
    const diceEls = document.querySelectorAll('.die');
    const dieEl = diceEls[index];
    dieEl.querySelector('.die-value').textContent = newValue;
    dieEl.classList.remove('is-three', 'triscendence');
    if (newValue === 3) dieEl.classList.add('is-three');

    // 实时更新结果面板
    const threeCount = currentResults.filter(r => r === 3).length;
    const chaos = 6 - threeCount;
    const isTriscendence = s.result.isTriscendence;
    const effectiveChaos = (isTriscendence || threeCount === 3) ? 0 : chaos;
    const success = threeCount >= 1;

    document.getElementById('threeCount').textContent = threeCount;
    const resultEl = document.getElementById('rollResult');
    if (isTriscendence) {
      resultEl.textContent = '✦ 三重升华 ✦';
      resultEl.className = 'stat-value triscendence';
    } else if (success) {
      resultEl.textContent = '成功';
      resultEl.className = 'stat-value success';
    } else {
      resultEl.textContent = '失败';
      resultEl.className = 'stat-value failure';
    }

    // 更新 QA 面板和预览
    this.renderQAAdjustPanel();
  },

  /** 确认 QA 调整并发送到服务器 */
  confirmQARoll() {
    if (!this.qaState || !this.qaState.active) return;
    // 先提取值，再清理状态
    const results = this.qaState.adjustedResults || this.qaState.result.results;
    const qaSpent = { ...this.qaState.qaSpent };
    const rollInfo = this.qaState.result.rollInfo;
    const overloadApplied = this.qaState.result.overloadApplied;
    const wasTriscendence = this.qaState.result.isTriscendence;

    this.exitQAAdjustMode();

    // 发送确认
    const btn = document.getElementById('rollBtn');
    btn.disabled = true;
    btn.innerHTML = '<span>确认中…</span>';
    btn.classList.remove('hidden');

    this.state.isRolling = true;
    Network.sendConfirmDice(results, qaSpent, rollInfo, overloadApplied, wasTriscendence);

    // 超时保护
    setTimeout(() => {
      if (this.state.isRolling) {
        this.state.isRolling = false;
        btn.disabled = false;
        btn.innerHTML = '<span class="btn-dice-icon">▼</span><span>投掷 6D4</span>';
      }
    }, 5000);
  },

  // ===== 额外骰子系统 =====

  /** 额外骰子面板是否展开 */
  _extraDiceOpen: false,

  initExtraDice() {
    this._extraDiceOpen = false;
    this.renderExtraDiceGrid();
  },

  toggleExtraDice() {
    this._extraDiceOpen = !this._extraDiceOpen;
    const panel = document.getElementById('extraDicePanel');
    const toggle = document.getElementById('extraDiceToggle');
    panel.classList.toggle('hidden', !this._extraDiceOpen);
    toggle.classList.toggle('open', this._extraDiceOpen);
  },

  renderExtraDiceGrid() {
    const grid = document.getElementById('extraDiceGrid');
    if (!grid) return;
    const counts = this.state.extraDiceCounts;
    let html = '';
    EXTRA_DICE_TYPES.forEach(dt => {
      const count = counts[dt.sides] || 0;
      html += `
        <div class="extra-dice-row">
          <span class="extra-dice-label">${dt.label}</span>
          <button class="extra-dice-btn extra-dice-minus" data-sides="${dt.sides}">−</button>
          <span class="extra-dice-count">${count}</span>
          <button class="extra-dice-btn extra-dice-plus" data-sides="${dt.sides}">+</button>
        </div>`;
    });
    grid.innerHTML = html;

    // 绑定加减按钮
    grid.querySelectorAll('.extra-dice-plus').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = parseInt(btn.dataset.sides);
        this.state.extraDiceCounts[s] = Math.min(9, (this.state.extraDiceCounts[s] || 0) + 1);
        this.renderExtraDiceGrid();
      });
    });
    grid.querySelectorAll('.extra-dice-minus').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = parseInt(btn.dataset.sides);
        this.state.extraDiceCounts[s] = Math.max(0, (this.state.extraDiceCounts[s] || 0) - 1);
        this.renderExtraDiceGrid();
      });
    });
  },

  /** 掷额外骰子 */
  rollExtraDice() {
    if (this.state.isRolling) return;
    const counts = this.state.extraDiceCounts;
    const dice = EXTRA_DICE_TYPES
      .map(dt => ({ sides: dt.sides, count: counts[dt.sides] || 0 }))
      .filter(d => d.count > 0);

    if (dice.length === 0) return;

    this.state.isRolling = true;
    const btn = document.getElementById('rollExtraBtn');
    btn.disabled = true;
    btn.textContent = '掷骰中…';

    Network.send({ type: 'roll_extra', dice });

    setTimeout(() => {
      if (this.state.isRolling) {
        this.state.isRolling = false;
        btn.disabled = false;
        btn.innerHTML = '🎲 掷额外骰子';
      }
    }, 5000);
  },

  /** 显示额外骰子结果 */
  applyExtraRollResult(msg) {
    this.state.isRolling = false;
    const btn = document.getElementById('rollExtraBtn');
    btn.disabled = false;
    btn.innerHTML = '🎲 掷额外骰子';

    // 构建显示
    const threeEl = document.getElementById('threeCount');
    const resultEl = document.getElementById('rollResult');
    const nameEl = document.getElementById('rolledByName');

    let detail, totalDisplay;
    if (msg.rolls.length === 1) {
      const r = msg.rolls[0];
      const values = r.values.join('+');
      detail = `${r.count}d${r.sides}: ${values}${r.count > 1 ? ' = ' + r.total : ''}`;
      totalDisplay = r.total;
    } else {
      detail = msg.rolls.map(r => {
        const values = r.values.join('+');
        return `${r.count}d${r.sides}: ${values}${r.count > 1 ? '=' + r.total : ''}`;
      }).join(' | ');
      totalDisplay = msg.grandTotal;
    }

    threeEl.textContent = totalDisplay;
    resultEl.textContent = detail;
    resultEl.className = 'stat-value';
    document.getElementById('rolledByStat').classList.add('visible');
    nameEl.textContent = msg.rolledBy + ' · 额外';
  },
};

// 暴露到全局（供 onclick 使用）
window.App = App;

// 启动
document.addEventListener('DOMContentLoaded', () => App.init());
