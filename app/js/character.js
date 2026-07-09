// ===== 三角机构 - 角色创建模块 =====

const Character = {
  step: 0,
  char: null,  // 当前编辑中的角色

  /** 初始化角色创建 */
  startNew() {
    this.char = {
      name: '',
      anomaly: null,
      reality: null,
      competency: null,
      relationships: Array.from({length: 6}, () => ({ name: '', connection: 0, notes: '', trait: '' })),
      qa: {},        // { id: points, ... }
      qaTotal: 0,
    };
    this.step = 0;
    this.showView();
    this.renderStep();
  },

  /** 编辑已有角色 */
  startEdit(charData) {
    this.char = JSON.parse(JSON.stringify(charData));
    this.step = 0;
    this.showView();
    this.renderStep();
  },

  showView() {
    document.getElementById('view-lobby').classList.add('hidden');
    document.getElementById('view-room').classList.add('hidden');
    document.getElementById('view-character').classList.remove('hidden');
  },

  hideView() {
    document.getElementById('view-character').classList.add('hidden');
    document.getElementById('view-lobby').classList.remove('hidden');
  },

  /** 渲染当前步骤 */
  renderStep() {
    const content = document.getElementById('charContent');
    const indicator = document.getElementById('stepIndicator');

    const steps = ['选择异常', '选择现实', '选择职能'];
    indicator.textContent = `${this.step + 1}/${steps.length} ${steps[this.step]}`;

    switch (this.step) {
      case 0: this.renderAnomalyStep(content); break;
      case 1: this.renderRealityStep(content); break;
      case 2: this.renderCompetencyStep(content); break;
    }
  },

  /** 第1步：选择异常 */
  renderAnomalyStep(container) {
    let html = `<p class="char-desc">选择你的异常体——它赋予你超自然能力。</p>
    <div class="arc-grid">`;

    ArcData.anomalies.forEach(a => {
      const selected = this.char.anomaly === a.id ? ' selected' : '';
      html += `
        <div class="arc-card${selected}" data-id="${a.id}">
          <div class="arc-card-header">
            <span class="arc-name">${a.name}</span>
            <span class="arc-tagline">${a.tagline}</span>
          </div>
          <div class="arc-card-body">
            <p class="arc-desc">${a.desc}</p>
            <ul class="arc-abilities">
              ${a.abilities.map(ab => `<li><strong>${ab.name}</strong>：${ab.desc}</li>`).join('')}
            </ul>
          </div>
        </div>`;
    });

    html += `</div>
    <div class="char-actions">
      <button class="btn btn-primary" id="charNextBtn" ${!this.char.anomaly ? 'disabled' : ''}>下一步 →</button>
    </div>`;

    container.innerHTML = html;

    // 点击选择
    container.querySelectorAll('.arc-card').forEach(el => {
      el.addEventListener('click', () => {
        container.querySelectorAll('.arc-card').forEach(c => c.classList.remove('selected'));
        el.classList.add('selected');
        this.char.anomaly = el.dataset.id;
        document.getElementById('charNextBtn').disabled = false;
      });
    });

    document.getElementById('charNextBtn').addEventListener('click', () => this.nextStep());
    document.getElementById('charBackBtn').addEventListener('click', () => this.hideView());
  },

  /** 第2步：选择现实 */
  renderRealityStep(container) {
    let html = `<p class="char-desc">选择你的现实——你在机构之外的生活和人际关系。</p>
    <div class="arc-grid">`;

    ArcData.realities.forEach(r => {
      const selected = this.char.reality === r.id ? ' selected' : '';
      html += `
        <div class="arc-card${selected}" data-id="${r.id}">
          <div class="arc-card-header">
            <span class="arc-name">${r.name}</span>
            <span class="arc-tagline">${r.tagline}</span>
          </div>
          <div class="arc-card-body">
            <p class="arc-desc">${r.desc}</p>
            <div class="arc-questions">
              ${r.questions.map(q => `<div class="arc-q"><em>${q.q}</em><br><span class="arc-example">例：${q.example}</span></div>`).join('')}
            </div>
          </div>
        </div>`;
    });

    html += `</div>
    <div class="char-actions">
      <button class="btn btn-small" id="charPrevBtn">← 上一步</button>
      <button class="btn btn-primary" id="charNextBtn" ${!this.char.reality ? 'disabled' : ''}>下一步 →</button>
    </div>`;

    container.innerHTML = html;

    container.querySelectorAll('.arc-card').forEach(el => {
      el.addEventListener('click', () => {
        container.querySelectorAll('.arc-card').forEach(c => c.classList.remove('selected'));
        el.classList.add('selected');
        this.char.reality = el.dataset.id;
        document.getElementById('charNextBtn').disabled = false;
      });
    });

    document.getElementById('charPrevBtn').addEventListener('click', () => this.prevStep());
    document.getElementById('charNextBtn').addEventListener('click', () => this.nextStep());
    document.getElementById('charBackBtn').onclick = () => this.prevStep();
  },

  /** 第3步：选择职能 + 自我评估 */
  renderCompetencyStep(container) {
    // 如果已经选了职能，渲染问题和QA结果
    if (this.char.competency) {
      this.renderAssessment(container);
      return;
    }

    let html = `<p class="char-desc">选择你的职能。</p>
    <div class="arc-grid">`;

    ArcData.competencies.forEach(c => {
      html += `
        <div class="arc-card" data-id="${c.id}">
          <div class="arc-card-header">
            <span class="arc-name">${c.name}</span>
            <span class="arc-tagline">${c.tagline}</span>
          </div>
          <div class="arc-card-body">
            <p class="arc-desc">${c.desc}</p>
            <div class="arc-comp-details">
              <ul>${c.permittedActs.map(a => `<li>${a}</li>`).join('')}</ul>
              <p><strong>首要指令：</strong>${c.primaryDirective}</p>
            </div>
          </div>
        </div>`;
    });

    html += `</div>
    <div class="char-actions">
      <button class="btn btn-small" id="charPrevBtn">← 上一步</button>
    </div>`;

    container.innerHTML = html;

    container.querySelectorAll('.arc-card').forEach(el => {
      el.addEventListener('click', () => {
        container.querySelectorAll('.arc-card').forEach(c => c.classList.remove('selected'));
        el.classList.add('selected');
        this.char.competency = el.dataset.id;
        // 进入自我评估
        this.renderAssessment(container);
      });
    });

    document.getElementById('charPrevBtn').addEventListener('click', () => this.prevStep());
    document.getElementById('charBackBtn').onclick = () => this.prevStep();
  },

  /** 渲染自我评估问题和QA结果 */
  renderAssessment(container) {
    const comp = ArcData.getCompetency(this.char.competency);
    if (!comp || !comp.selfAssessment) return;

    this.char.answers = this.char.answers || [];
    this.char.qa = this.char.qa || {};

    let html = `<p class="char-desc">回答以下问题来确定你的资质保证（QA）。</p>
    <div class="assessment-list">`;

    comp.selfAssessment.forEach((item, qi) => {
      const answered = this.char.answers[qi] !== undefined;
      html += `
        <div class="assess-item" data-q="${qi}">
          <div class="assess-q">第${qi + 1}问：${item.q}</div>
          <div class="assess-choices">`;

      item.choices.forEach((choice, ci) => {
        const selected = this.char.answers[qi] === ci ? ' selected' : '';
        html += `
          <div class="assess-choice${selected}" data-q="${qi}" data-c="${ci}">
            <span class="assess-radio"></span>
            <span>${choice.label}</span>
          </div>`;
      });

      html += `</div></div>`;
    });

    // QA 结果预览
    html += `</div>
    <div class="qa-result" id="qaResult">
      <h3>资质保证预览</h3>
      <div class="qa-bars" id="qaBars">`;

    ArcData.aptitudes.forEach(a => {
      const val = this.char.qa[a.name] || 0;
      html += `
        <div class="qa-bar-item">
          <div class="qa-bar-label">${a.name}</div>
          <div class="qa-bar-track">
            <div class="qa-bar-fill" data-id="${a.name}" style="width: ${(val / 3) * 100}%"></div>
          </div>
          <span class="qa-bar-val" id="qav-${a.name}">${val}</span>
        </div>`;
    });

    html += `</div>
      <p class="qa-total">总计：<span id="qaTotal">${this.char.qaTotal || 0}</span> / 9</p>
    </div>
    <div class="char-actions">
      <button class="btn btn-small" id="charPrevBtn">← 返回选职能</button>
      <button class="btn btn-primary" id="charFinishBtn" ${this.char.qaTotal !== 9 ? 'disabled' : ''}>完成角色</button>
    </div>`;

    container.innerHTML = html;

    // 选择答案
    container.querySelectorAll('.assess-choice').forEach(el => {
      el.addEventListener('click', () => {
        const qi = parseInt(el.dataset.q);
        const ci = parseInt(el.dataset.c);
        this.selectAnswer(qi, ci);
        // 刷新UI
        this.renderAssessment(container);
      });
    });

    document.getElementById('charPrevBtn').addEventListener('click', () => {
      this.char.competency = null;
      this.char.answers = [];
      this.char.qa = {};
      this.char.qaTotal = 0;
      this.renderCompetencyStep(container);
    });
    document.getElementById('charFinishBtn').addEventListener('click', () => this.finish());
    document.getElementById('charBackBtn').onclick = () => {
      this.char.competency = null;
      this.char.answers = [];
      this.char.qa = {};
      this.char.qaTotal = 0;
      this.prevStep();
    };
  },

  /** 选择答案并更新QA */
  selectAnswer(qi, ci) {
    const comp = ArcData.getCompetency(this.char.competency);
    if (!comp || !comp.selfAssessment[qi]) return;

    // 如果之前选过这个问题的答案，减去旧答案的QA
    if (this.char.answers[qi] !== undefined) {
      const oldChoice = comp.selfAssessment[qi].choices[this.char.answers[qi]];
      if (oldChoice) {
        Object.keys(oldChoice.qa).forEach(k => {
          this.char.qa[k] = (this.char.qa[k] || 0) - oldChoice.qa[k];
        });
      }
    }

    this.char.answers[qi] = ci;

    // 加上新答案的QA
    const newChoice = comp.selfAssessment[qi].choices[ci];
    Object.keys(newChoice.qa).forEach(k => {
      this.char.qa[k] = (this.char.qa[k] || 0) + newChoice.qa[k];
    });

    // 重新计算总数
    this.char.qaTotal = Object.values(this.char.qa).reduce((s, v) => s + v, 0);
  },

  /** 完成角色 */
  finish() {
    if (this.char.qaTotal !== 9) {
      alert('需要分配正好 9 点资质保证！');
      return;
    }
    // 保存到 localStorage
    this.char.id = Date.now();
    this.saveToLocal();
    this.hideView();

    // 如果已登录，同步到服务器
    if (window.App && window.App.authState && window.App.authState.username) {
      window.App.saveCharacterToServer(this.char, (ok) => {
        if (ok) {
          window.App.showToast('✅ 角色已保存到服务器');
        }
      });
    }

    // 触发事件
    const evt = new CustomEvent('character-created', { detail: this.char });
    document.dispatchEvent(evt);
  },

  saveToLocal() {
    try {
      if (this.char) {
        if (this.char.overload === undefined) this.char.overload = 0;
        if (this.char.reward === undefined) this.char.reward = 0;
        if (this.char.penalty === undefined) this.char.penalty = 0;
        if (this.char.qa === undefined) this.char.qa = {};
        if (!this.char.relationships || this.char.relationships.length < 6) {
          const old = this.char.relationships || [];
          this.char.relationships = Array.from({length: 6}, (_, i) => old[i] || { name: '', connection: 0, notes: '', trait: '' });
        }
      }
      localStorage.setItem('ta_character', JSON.stringify(this.char));
    } catch (e) {}
  },

  loadFromLocal() {
    try {
      const data = localStorage.getItem('ta_character');
      if (data) {
        this.char = JSON.parse(data);
        if (this.char.overload === undefined) this.char.overload = 0;
        if (this.char.reward === undefined) this.char.reward = 0;
        if (this.char.penalty === undefined) this.char.penalty = 0;
        if (this.char.qa === undefined) this.char.qa = {};
        // 兼容旧数据：升级关系到 6 条
        if (!this.char.relationships || this.char.relationships.length < 6) {
          const old = this.char.relationships || [];
          this.char.relationships = Array.from({length: 6}, (_, i) => old[i] || { name: '', connection: 0, notes: '', trait: '' });
        }
        return this.char;
      }
    } catch (e) {}
    return null;
  },

  hasCharacter() {
    return !!this.loadFromLocal();
  },

  /** 获取角色摘要（用于显示在玩家列表旁） */
  getSummary(charData) {
    const c = charData || this.char;
    if (!c || !c.anomaly) return null;
    const a = ArcData.getAnomaly(c.anomaly);
    const r = ArcData.getReality(c.reality);
    const comp = ArcData.getCompetency(c.competency);
    return {
      name: c.name || '无名特工',
      anomaly: a ? a.name : c.anomaly,
      reality: r ? r.name : c.reality,
      competency: comp ? comp.name : c.competency,
      qa: c.qa,
    };
  },

  nextStep() {
    if (this.step < 2) {
      this.step++;
      this.renderStep();
    }
  },

  prevStep() {
    if (this.step > 0) {
      this.step--;
      this.renderStep();
    }
  },
};
