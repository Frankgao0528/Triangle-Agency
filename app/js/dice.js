// ===== 三角机构 - 骰子核心逻辑 =====

const Dice = {
  /** 投掷 6D4，返回结果数组和统计 */
  roll() {
    const results = [];
    for (let i = 0; i < 6; i++) {
      results.push(Math.floor(Math.random() * 4) + 1);
    }
    return this.analyze(results);
  },

  /** 分析骰子结果 */
  analyze(results) {
    const threeCount = results.filter(r => r === 3).length;
    const nonThree = results.filter(r => r !== 3);
    const chaos = nonThree.length; // 每颗非3的骰子产生1混沌
    const success = threeCount >= 1;
    const isTriscendence = threeCount === 3; // 恰好3个3（调整前）

    return {
      results,           // [1,2,3,4,...] 原始结果
      threeCount,        // 3的数量
      chaos,             // 产生的混沌
      success,           // 是否成功
      failure: !success, // 是否失败
      isTriscendence,    // 是否三重升华
      // 三重升华或恰好3个3（稳定）时不产生混沌
      effectiveChaos: (isTriscendence || threeCount === 3) ? 0 : chaos,

      /** 统计各面数量 */
      counts: {
        1: results.filter(r => r === 1).length,
        2: results.filter(r => r === 2).length,
        3: threeCount,
        4: results.filter(r => r === 4).length,
      },
    };
  },

  /** 格式化骰面显示 */
  formatFace(value) {
    const faces = {
      1: '1', 2: '2', 3: '3', 4: '4',
    };
    return faces[value] || value;
  },

  /** 调整单个骰面（本地 QA 调整用） */
  adjustDie(result, index, newValue) {
    const newResults = [...result.results];
    newResults[index] = newValue;
    return this.analyze(newResults);
  },

  /** 生成历史记录条目 */
  makeHistoryEntry(result) {
    const entry = {
      id: Date.now(),
      time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      results: result.results,
      threeCount: result.threeCount,
      chaos: result.effectiveChaos,
      success: result.success,
      isTriscendence: result.isTriscendence,
    };
    return entry;
  },
};
