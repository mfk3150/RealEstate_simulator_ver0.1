/**
 * 不動産投資 CFシミュレーター UIコントローラ & チャート描画
 */
(function () {
  'use strict';

  const AUTOSAVE_KEY = 'cf_simulator_autosave_v1';
  const SAVED_LIST_KEY = 'cf_simulator_saved_list_v1';

  const PRESETS = {
    oldWood: {
      label: '築古木造',
      property: { price: 1700, gross: 12.0, structure: 4, elapsed: 37, area: 85 },
    },
    woodApt: {
      label: '木造アパート',
      property: { price: 4000, gross: 10.0, structure: 4, elapsed: 15, area: 120 },
    },
    rc: {
      label: '一棟RCマンション',
      property: { price: 12000, gross: 8.0, structure: 2, elapsed: 20, area: 350 },
    },
    condo: {
      label: '区分マンション',
      property: { price: 2500, gross: 5.5, structure: 2, elapsed: 5, area: 45 },
    },
    house: {
      label: '築古戸建',
      property: { price: 800, gross: 14.0, structure: 4, elapsed: 30, area: 75 },
    },
  };

  let state = null;
  let lastResult = null;
  let chartInstance = null;
  let chartRangeYears = 35;
  let nextRepairId = 2;
  let toastTimer = null;

  // ---------------------------------------------------------------------------
  // Utility helpers
  // ---------------------------------------------------------------------------
  function normalizeNumberStr(raw) {
    if (typeof raw === 'number') return String(raw);
    return String(raw || '')
      .replace(/[０-９]/g, (s) => String.fromCharCode(s.charCodeAt(0) - 0xfee0))
      .replace(/[．。]/g, '.')
      .replace(/[－ー―]/g, '-')
      .replace(/[,，\s]/g, '');
  }

  function parseNum(raw, fallback = NaN) {
    const str = normalizeNumberStr(raw);
    if (str === '' || str === '-' || str === '.') return fallback;
    const val = Number(str);
    return Number.isFinite(val) ? val : fallback;
  }

  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
  }

  function fmtInt(val) {
    return Math.round(val).toLocaleString('ja-JP');
  }

  function fmt1(val) {
    return (Math.round(val * 10) / 10).toLocaleString('ja-JP', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, 2400);
  }

  // ---------------------------------------------------------------------------
  // State Persistence
  // ---------------------------------------------------------------------------
  function createInitialState() {
    const defaultProp = { ...PRESETS.oldWood.property };
    return {
      property: defaultProp,
      details: CFCalculator.createDefaultDetails(defaultProp),
    };
  }

  function loadAutosave() {
    try {
      const raw = localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.property && parsed.details) {
        if (!Array.isArray(parsed.details.extRepairs) || parsed.details.extRepairs.length === 0) {
          parsed.details.extRepairs = [{ id: 1, year: 12, cost: Math.round(parsed.property.area || 0) }];
        }
        const maxId = parsed.details.extRepairs.reduce((m, r) => Math.max(m, Number(r.id) || 0), 1);
        nextRepairId = maxId + 1;
        return parsed;
      }
    } catch (e) {
      console.warn('Autosave load failed:', e);
    }
    return null;
  }

  function saveAutosave() {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(state));
    } catch (e) {
      // ignore quota errors
    }
  }

  function getSavedList() {
    try {
      const raw = localStorage.getItem(SAVED_LIST_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function setSavedList(list) {
    try {
      localStorage.setItem(SAVED_LIST_KEY, JSON.stringify(list));
    } catch (e) {
      showToast('保存容量の上限に達しました');
    }
    updateSavedCountBadge();
  }

  function updateSavedCountBadge() {
    const countEl = document.getElementById('savedCount');
    if (countEl) {
      countEl.textContent = String(getSavedList().length);
    }
  }

  // ---------------------------------------------------------------------------
  // Populate Static Select Options
  // ---------------------------------------------------------------------------
  function populateSelects() {
    const elapsedSel = document.getElementById('propElapsed');
    for (let y = 0; y <= 100; y++) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      elapsedSel.appendChild(opt);
    }

    const rentSel = document.getElementById('detRentChangeRate');
    for (let i = 0; i <= 20; i++) {
      const rate = -5.0 + i * 0.5;
      const opt = document.createElement('option');
      opt.value = rate.toFixed(1);
      opt.textContent = `${rate > 0 ? '+' : ''}${rate.toFixed(1)}%`;
      rentSel.appendChild(opt);
    }

    const taxSel = document.getElementById('detTaxRate');
    for (let r = 0; r <= 100; r++) {
      const opt = document.createElement('option');
      opt.value = String(r);
      opt.textContent = `${r}%`;
      taxSel.appendChild(opt);
    }
  }

  // ---------------------------------------------------------------------------
  // Sync State <-> DOM
  // ---------------------------------------------------------------------------
  function syncPropertyInputsFromState() {
    document.getElementById('propPrice').value = state.property.price;
    document.getElementById('propGross').value = CFCalculator.round2(state.property.gross);
    document.getElementById('propStructure').value = String(state.property.structure);
    document.getElementById('propElapsed').value = String(state.property.elapsed);
    document.getElementById('propArea').value = state.property.area;
  }

  function syncDetailInputsFromState(skipActiveId) {
    const setVal = (id, val) => {
      if (skipActiveId && document.activeElement && document.activeElement.id === id) return;
      const el = document.getElementById(id);
      if (el) el.value = String(val);
    };

    const purchaseTotal = CFCalculator.calcPurchaseTotal(state.property.price);
    const estIncome = CFCalculator.calcEstimatedAnnualIncome(
      state.property.price,
      state.property.gross
    );

    // Own funds slider bounds
    const sliderOwn = document.getElementById('sliderOwnFunds');
    sliderOwn.max = String(Math.max(purchaseTotal, 100));
    document.getElementById('maxOwnFundsLabel').textContent = `${fmtInt(purchaseTotal)}万円`;

    setVal('detOwnFunds', state.details.ownFunds);
    sliderOwn.value = String(clamp(state.details.ownFunds, 0, Number(sliderOwn.max)));

    setVal('detInterestRate', CFCalculator.round1(state.details.interestRate));
    document.getElementById('sliderInterestRate').value = String(
      clamp(state.details.interestRate, 0, 5)
    );

    setVal('detLoanPeriod', state.details.loanPeriod);
    document.getElementById('sliderLoanPeriod').value = String(
      clamp(state.details.loanPeriod, 1, 50)
    );

    setVal('detOccupancyRate', state.details.occupancyRate);
    document.getElementById('sliderOccupancyRate').value = String(
      clamp(state.details.occupancyRate, 0, 100)
    );

    setVal('detPropertyPrice', state.property.price);
    setVal('detBuildingPrice', state.details.buildingPrice);

    document.getElementById('radioInd').checked = !state.details.corporateFlag;
    document.getElementById('radioCorp').checked = Boolean(state.details.corporateFlag);

    setVal('detEstAnnualIncome', estIncome);
    document.getElementById('detRentChangeRate').value = Number(state.details.rentChangeRate).toFixed(1);
    document.getElementById('detTaxRate').value = String(Math.round(state.details.taxRate));

    setVal('detFixedCityTax', state.details.fixedCityTax);
    setVal('detOtherCost', state.details.otherCost);
    setVal('detAdminCostRate', state.details.adminCostRate);
    setVal('detRepairCostRate', state.details.repairCostRate);
  }

  function renderRepairList() {
    const listEl = document.getElementById('repairList');
    const repairs = state.details.extRepairs;
    const btnAdd = document.getElementById('btnAddRepair');
    btnAdd.style.display = repairs.length >= 5 ? 'none' : '';

    listEl.innerHTML = '';
    repairs.forEach((rep, idx) => {
      const row = document.createElement('div');
      row.className = 'repair-item';

      const idxLabel = document.createElement('span');
      idxLabel.className = 'repair-index';
      idxLabel.textContent = `${idx + 1}回目`;

      // Year select
      const yearWrap = document.createElement('div');
      yearWrap.className = 'input-group';
      yearWrap.style.width = '112px';
      const yearSel = document.createElement('select');
      yearSel.className = 'input-control';
      yearSel.style.padding = '6px 8px';
      yearSel.style.fontSize = '13px';
      for (let y = 1; y <= 50; y++) {
        const opt = document.createElement('option');
        opt.value = String(y);
        opt.textContent = `${y}年後`;
        if (y === Number(rep.year)) opt.selected = true;
        yearSel.appendChild(opt);
      }
      yearSel.addEventListener('change', () => {
        rep.year = Number(yearSel.value);
        recalculateAndRender();
      });
      yearWrap.appendChild(yearSel);

      const sepText = document.createElement('span');
      sepText.textContent = 'に';
      sepText.style.fontSize = '12.5px';
      sepText.style.color = 'var(--text-subtle)';

      // Cost input
      const costWrap = document.createElement('div');
      costWrap.className = 'input-group cond-input-sm';
      const costInput = document.createElement('input');
      costInput.type = 'text';
      costInput.inputMode = 'numeric';
      costInput.className = 'input-control text-right';
      costInput.value = String(rep.cost);
      costInput.addEventListener('input', () => {
        const v = parseNum(costInput.value);
        if (!isNaN(v) && v >= 0 && v <= 99999) {
          rep.cost = Math.round(v);
          costWrap.classList.remove('is-invalid');
          recalculateAndRender(true);
        } else if (costInput.value.trim() === '') {
          rep.cost = 0;
          costWrap.classList.remove('is-invalid');
          recalculateAndRender(true);
        } else {
          costWrap.classList.add('is-invalid');
        }
      });
      costInput.addEventListener('blur', () => {
        costInput.value = String(rep.cost);
        costWrap.classList.remove('is-invalid');
      });
      const costUnit = document.createElement('span');
      costUnit.className = 'input-unit';
      costUnit.textContent = '万円';
      costWrap.appendChild(costInput);
      costWrap.appendChild(costUnit);

      row.appendChild(idxLabel);
      row.appendChild(yearWrap);
      row.appendChild(sepText);
      row.appendChild(costWrap);

      if (repairs.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger-ghost no-print';
        delBtn.textContent = '✕ 削除';
        delBtn.addEventListener('click', () => {
          state.details.extRepairs.splice(idx, 1);
          renderRepairList();
          recalculateAndRender();
        });
        row.appendChild(delBtn);
      }

      listEl.appendChild(row);
    });
  }

  // ---------------------------------------------------------------------------
  // Core Simulation & Rendering
  // ---------------------------------------------------------------------------
  function recalculateAndRender(skipActiveInputSync = false) {
    lastResult = CFCalculator.simulate(state);
    saveAutosave();

    // Update computed readouts
    const meta = lastResult.meta;
    document.getElementById('dispPurchaseExpense').textContent = fmtInt(meta.purchaseExpense);
    document.getElementById('dispDebt').textContent = fmtInt(meta.debt);
    document.getElementById('dispDepreciation').textContent = fmtInt(meta.annualDepreciation);
    document.getElementById('dispBasicAnnualCost').textContent = fmt1(meta.basicAnnualCost);
    document.getElementById('dispAnnualLoan').textContent = fmtInt(meta.annualLoanPMT);

    syncDetailInputsFromState(skipActiveInputSync);
    renderKpiCards(lastResult);
    renderChart(lastResult);
    renderTable(lastResult);
  }

  function renderKpiCards(result) {
    const s = result.summary;
    const grid = document.getElementById('kpiGrid');

    const y1Class = s.year1CF >= 0 ? 'kpi-positive' : 'kpi-negative';
    const y1ValClass = s.year1CF >= 0 ? 'val-pos' : 'val-neg';
    const y1Monthly = Math.round((s.year1CF * 10000) / 12);

    const loanMonthly = Math.round((s.annualLoanRepayment * 10000) / 12);
    const cum10ValClass = s.cum10 >= 0 ? 'val-teal' : 'val-neg';
    const cum20ValClass = s.cum20 >= 0 ? 'val-blue' : 'val-neg';
    const bestValClass = s.bestExitTotal >= 0 ? 'val-pos' : 'val-neg';

    grid.innerHTML = `
      <div class="kpi-card ${y1Class}">
        <div class="kpi-label">初年度 税引後CF</div>
        <div class="kpi-value num ${y1ValClass}">${fmt1(s.year1CF)}<span class="kpi-unit">万円/年</span></div>
        <div class="kpi-sub num">月額換算: ${y1Monthly >= 0 ? '+' : ''}${y1Monthly.toLocaleString('ja-JP')}円</div>
      </div>

      <div class="kpi-card kpi-amber">
        <div class="kpi-label">年間ローン返済額</div>
        <div class="kpi-value num val-amber">${fmtInt(s.annualLoanRepayment)}<span class="kpi-unit">万円/年</span></div>
        <div class="kpi-sub num">月${loanMonthly.toLocaleString('ja-JP')}円 / ${s.loanPeriod}年 (借入${fmtInt(s.debt)}万)</div>
      </div>

      <div class="kpi-card kpi-teal">
        <div class="kpi-label">10年目 累計CF</div>
        <div class="kpi-value num ${cum10ValClass}">${fmtInt(s.cum10)}<span class="kpi-unit">万円</span></div>
        <div class="kpi-sub num">10年目売却時手残り: ${fmtInt(s.sale10)}万円</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">20年目 累計CF</div>
        <div class="kpi-value num ${cum20ValClass}">${fmtInt(s.cum20)}<span class="kpi-unit">万円</span></div>
        <div class="kpi-sub num">30年目累計CF: ${fmtInt(s.cum30)}万円</div>
      </div>

      <div class="kpi-card kpi-positive">
        <div class="kpi-label">売却時累計CF 最大年</div>
        <div class="kpi-value num ${bestValClass}">${s.bestExitYear}<span class="kpi-unit">年目 (${fmtInt(s.bestExitTotal)}万円)</span></div>
        <div class="kpi-sub num">想定売却価格: ${fmtInt(s.bestExitSalePrice)}万円</div>
      </div>

      <div class="kpi-card kpi-purple">
        <div class="kpi-label">減価償却期間</div>
        <div class="kpi-value num val-purple">${s.depreciationYears}<span class="kpi-unit">年間</span></div>
        <div class="kpi-sub num">償却費: 約${fmt1(s.annualDepreciation)}万円/年</div>
      </div>
    `;
  }

  function renderChart(result) {
    const container = document.getElementById('cfChart');
    if (!container || typeof echarts === 'undefined') return;

    if (!chartInstance) {
      chartInstance = echarts.init(container);
      window.addEventListener('resize', () => {
        if (chartInstance) chartInstance.resize();
      });
    }

    const rows = result.rows;
    const xLabels = rows.map((r) => `${r.year}年`);
    const cfData = rows.map((r) => CFCalculator.round1(r.cashflow));
    const incomeData = rows.map((r) => CFCalculator.round1(r.income));
    const spendingData = rows.map((r) => CFCalculator.round1(r.spending));
    const cumData = rows.map((r) => CFCalculator.round1(r.cumulative));
    const totalData = rows.map((r) => CFCalculator.round1(r.total));

    // Build event markers on CF line
    const markPoints = [];
    rows.forEach((r, idx) => {
      if (r.events.length > 0) {
        markPoints.push({
          coord: [idx, CFCalculator.round1(r.cashflow)],
          value: r.events.join('\n'),
          itemStyle: {
            color: '#0f172a',
            borderColor: '#ffffff',
            borderWidth: 2,
          },
          label: {
            show: true,
            position: 'top',
            distance: 8,
            formatter: r.events.join('\n'),
            color: '#ffffff',
            backgroundColor: 'rgba(15, 23, 42, 0.92)',
            borderRadius: 4,
            padding: [4, 7],
            fontSize: 10.5,
            fontWeight: 700,
            lineHeight: 14,
          },
          symbol: 'circle',
          symbolSize: 9,
        });
      }
    });

    const isMobile = window.innerWidth <= 640;
    const endPercent = (chartRangeYears / 50) * 100;

    const option = {
      animationDuration: 320,
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'cross',
          lineStyle: { color: '#94a3b8', type: 'dashed' },
        },
        backgroundColor: 'rgba(255, 255, 255, 0.97)',
        borderColor: '#cbd5e1',
        borderWidth: 1,
        textStyle: { color: '#0f172a', fontSize: 12 },
        extraCssText: 'box-shadow: 0 8px 24px rgba(15,23,42,0.14); border-radius: 8px;',
        formatter: function (params) {
          if (!params || params.length === 0) return '';
          const idx = params[0].dataIndex;
          const r = rows[idx];
          if (!r) return '';

          const dot = (color) =>
            `<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${color};margin-right:6px;"></span>`;

          let html = `<div style="font-weight:700;margin-bottom:6px;padding-bottom:4px;border-bottom:1px solid #e2e8f0;color:#0f2942;">
            ${r.year}年目 <span style="font-weight:500;color:#64748b;font-size:11px;">(築${r.buildingAge}年)</span>
          </div>`;

          html += `<table style="border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;">`;
          html += `<tr><td style="padding:2px 12px 2px 0;">${dot('#e11d48')}税引後CF</td><td style="text-align:right;font-weight:700;color:${r.cashflow >= 0 ? '#059669' : '#dc2626'};">${fmt1(r.cashflow)} 万円</td></tr>`;
          html += `<tr><td style="padding:2px 12px 2px 0;">${dot('#0d9488')}実質年間収入</td><td style="text-align:right;font-weight:600;">${fmt1(r.income)} 万円</td></tr>`;
          html += `<tr><td style="padding:2px 12px 2px 0;">${dot('#ea580c')}支出合計</td><td style="text-align:right;font-weight:600;">${fmt1(r.spending)} 万円</td></tr>`;
          html += `<tr><td style="padding:2px 12px 2px 0;">${dot('#a855f7')}累計CF</td><td style="text-align:right;font-weight:700;">${fmt1(r.cumulative)} 万円</td></tr>`;
          html += `<tr><td style="padding:2px 12px 2px 0;">${dot('#38bdf8')}売却時累計CF</td><td style="text-align:right;font-weight:700;color:${r.total >= 0 ? '#1d4ed8' : '#dc2626'};">${fmt1(r.total)} 万円</td></tr>`;
          html += `<tr><td style="padding:4px 12px 0 0;color:#64748b;font-size:11px;">(想定売却価格)</td><td style="text-align:right;color:#64748b;font-size:11px;">${fmt1(r.sale)} 万円</td></tr>`;
          html += `<tr><td style="padding:2px 12px 0 0;color:#64748b;font-size:11px;">(ローン残債)</td><td style="text-align:right;color:#64748b;font-size:11px;">${fmt1(r.remainingDebt)} 万円</td></tr>`;
          html += `</table>`;

          if (r.events.length > 0) {
            html += `<div style="margin-top:6px;padding-top:5px;border-top:1px dashed #e2e8f0;font-size:11px;font-weight:700;color:#b91c1c;">★ イベント: ${r.events.join(' / ')}</div>`;
          }
          return html;
        },
      },
      legend: {
        top: 0,
        left: isMobile ? 0 : 'center',
        itemWidth: 14,
        itemHeight: 10,
        textStyle: { fontSize: isMobile ? 10.5 : 12, color: '#334155' },
        data: ['CF(左軸)', '実質年間収入(左軸)', '支出(左軸)', '累計CF(右軸)', '売却時累計CF(右軸)'],
      },
      grid: {
        top: isMobile ? 58 : 48,
        left: isMobile ? 48 : 62,
        right: isMobile ? 52 : 68,
        bottom: 66,
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: '#94a3b8' } },
        axisLabel: {
          color: '#475569',
          fontSize: 11,
          interval: function (index) {
            return (index + 1) % 5 === 0 || index === 0;
          },
        },
      },
      yAxis: [
        {
          type: 'value',
          name: '(万円)',
          nameTextStyle: { color: '#64748b', fontSize: 11, align: 'right', padding: [0, 6, 0, 0] },
          axisLabel: {
            color: '#475569',
            fontSize: 11,
            formatter: (v) => fmtInt(v),
          },
          splitLine: { lineStyle: { color: '#e2e8f0' } },
        },
        {
          type: 'value',
          name: '(万円)',
          nameTextStyle: { color: '#64748b', fontSize: 11, align: 'left', padding: [0, 0, 0, 6] },
          axisLabel: {
            color: '#475569',
            fontSize: 11,
            formatter: (v) => fmtInt(v),
          },
          splitLine: { show: false },
        },
      ],
      dataZoom: [
        {
          type: 'slider',
          xAxisIndex: 0,
          start: 0,
          end: endPercent,
          height: 22,
          bottom: 10,
          borderColor: '#cbd5e1',
          fillerColor: 'rgba(37, 99, 235, 0.14)',
          handleStyle: { color: '#2563eb' },
        },
        {
          type: 'inside',
          xAxisIndex: 0,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
        },
      ],
      series: [
        {
          name: '累計CF(右軸)',
          type: 'bar',
          yAxisIndex: 1,
          barGap: '-100%',
          barMaxWidth: 20,
          itemStyle: {
            color: 'rgba(168, 85, 247, 0.36)',
            borderRadius: [2, 2, 0, 0],
          },
          data: cumData,
          z: 1,
        },
        {
          name: '売却時累計CF(右軸)',
          type: 'bar',
          yAxisIndex: 1,
          barMaxWidth: 20,
          itemStyle: {
            color: 'rgba(56, 189, 248, 0.42)',
            borderRadius: [2, 2, 0, 0],
          },
          data: totalData,
          z: 2,
        },
        {
          name: '実質年間収入(左軸)',
          type: 'line',
          yAxisIndex: 0,
          symbol: 'none',
          lineStyle: { color: '#0d9488', width: 2.2 },
          itemStyle: { color: '#0d9488' },
          data: incomeData,
          z: 4,
        },
        {
          name: '支出(左軸)',
          type: 'line',
          yAxisIndex: 0,
          symbol: 'none',
          lineStyle: { color: '#ea580c', width: 2.2 },
          itemStyle: { color: '#ea580c' },
          data: spendingData,
          z: 5,
        },
        {
          name: 'CF(左軸)',
          type: 'line',
          yAxisIndex: 0,
          symbol: 'circle',
          symbolSize: 4,
          showSymbol: false,
          lineStyle: { color: '#e11d48', width: 2.8 },
          itemStyle: { color: '#e11d48' },
          data: cfData,
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#64748b', width: 1.2, type: 'solid' },
            label: { show: false },
            data: [{ yAxis: 0 }],
          },
          markPoint: {
            data: markPoints,
            animation: false,
          },
          z: 6,
        },
      ],
    };

    chartInstance.setOption(option, true);
  }

  function renderTable(result) {
    const tbody = document.getElementById('cfTableBody');
    if (!tbody) return;

    const htmlRows = result.rows.map((r) => {
      const cfClass = r.cashflow >= 0 ? 'val-pos' : 'val-neg';
      const cumClass = r.cumulative >= 0 ? 'val-teal' : 'val-neg';
      const totalClass = r.total >= 0 ? 'val-blue' : 'val-neg';

      const eventTags = r.events
        .map((ev) => {
          let cls = 'tag-repair';
          if (ev === 'ローン完済') cls = 'tag-loan';
          else if (ev === '減価償却終了') cls = 'tag-dep';
          return `<span class="event-tag ${cls}">${escapeHtml(ev)}</span>`;
        })
        .join('');

      return `
        <tr>
          <td>${r.year}年目</td>
          <td class="col-center">築${r.buildingAge}年</td>
          <td>${fmt1(r.income)}</td>
          <td class="col-muted">${fmt1(r.annualCost)}</td>
          <td class="${r.extRepairCost > 0 ? 'val-neg col-strong' : 'col-muted'}">${r.extRepairCost > 0 ? fmtInt(r.extRepairCost) : '-'}</td>
          <td>${fmt1(r.loanRepayment)}</td>
          <td class="col-muted">${fmt1(r.principal)}</td>
          <td class="col-muted">${fmt1(r.interest)}</td>
          <td class="col-muted">${fmtInt(r.remainingDebt)}</td>
          <td class="col-muted">${r.depreciation > 0 ? fmt1(r.depreciation) : '0.0'}</td>
          <td class="col-muted">${fmt1(r.incomeTax)}</td>
          <td class="col-strong ${cfClass}">${fmt1(r.cashflow)}</td>
          <td class="col-strong ${cumClass}">${fmt1(r.cumulative)}</td>
          <td>${fmtInt(r.sale)}</td>
          <td class="col-strong ${totalClass}">${fmt1(r.total)}</td>
          <td class="col-left">${eventTags || '-'}</td>
        </tr>
      `;
    });

    tbody.innerHTML = htmlRows.join('');
  }

  // ---------------------------------------------------------------------------
  // Event Handlers: Property Form & Presets
  // ---------------------------------------------------------------------------
  function applyPropertyForm() {
    const price = parseNum(document.getElementById('propPrice').value);
    const gross = parseNum(document.getElementById('propGross').value);
    const structure = Number(document.getElementById('propStructure').value);
    const elapsed = Number(document.getElementById('propElapsed').value);
    const area = parseNum(document.getElementById('propArea').value);

    const validPrice = !isNaN(price) && price >= 0 && price <= 999999;
    const validGross = !isNaN(gross) && gross >= 0 && gross <= 100;
    const validArea = !isNaN(area) && area >= 0 && area <= 99999;

    document.getElementById('wrapPropPrice').classList.toggle('is-invalid', !validPrice);
    document.getElementById('wrapPropGross').classList.toggle('is-invalid', !validGross);
    document.getElementById('wrapPropArea').classList.toggle('is-invalid', !validArea);

    const errBanner = document.getElementById('formErrorBanner');
    if (!validPrice || !validGross || !validArea) {
      errBanner.classList.add('visible');
      return;
    }
    errBanner.classList.remove('visible');

    state.property.price = Math.round(price);
    state.property.gross = CFCalculator.round2(gross);
    state.property.structure = structure;
    state.property.elapsed = elapsed;
    state.property.area = CFCalculator.round2(area);

    const shouldResetDetails = document.getElementById('chkResetOnApply').checked;
    if (shouldResetDetails) {
      state.details = CFCalculator.createDefaultDetails(state.property);
      renderRepairList();
      showToast('物件情報と詳細条件（目安値）を反映しました');
    } else {
      // 詳細条件キープ（上限超過のみ安全調整）
      const maxOwn = CFCalculator.calcPurchaseTotal(state.property.price);
      if (state.details.ownFunds > maxOwn) {
        state.details.ownFunds = maxOwn;
      }
      if (state.details.buildingPrice > state.property.price) {
        state.details.buildingPrice = state.property.price;
      }
      showToast('詳細条件をキープしたまま物件情報を反映しました');
    }

    syncPropertyInputsFromState();
    recalculateAndRender();
  }

  function applyPreset(key) {
    const preset = PRESETS[key];
    if (!preset) return;
    state.property = { ...preset.property };
    state.details = CFCalculator.createDefaultDetails(state.property);
    nextRepairId = 2;
    syncPropertyInputsFromState();
    renderRepairList();
    recalculateAndRender();
    showToast(`「${preset.label}」の条件をセットしました`);
  }

  // ---------------------------------------------------------------------------
  // Event Handlers: Detailed Controls
  // ---------------------------------------------------------------------------
  function bindDetailControls() {
    // 1. Own Funds
    const detOwn = document.getElementById('detOwnFunds');
    const sldOwn = document.getElementById('sliderOwnFunds');
    detOwn.addEventListener('input', () => {
      const v = parseNum(detOwn.value);
      const maxOwn = CFCalculator.calcPurchaseTotal(state.property.price);
      if (!isNaN(v) && v >= 0) {
        state.details.ownFunds = clamp(Math.round(v), 0, maxOwn);
        sldOwn.value = String(state.details.ownFunds);
        recalculateAndRender(true);
      }
    });
    detOwn.addEventListener('blur', () => {
      detOwn.value = String(state.details.ownFunds);
    });
    sldOwn.addEventListener('input', () => {
      state.details.ownFunds = Number(sldOwn.value);
      detOwn.value = String(state.details.ownFunds);
      recalculateAndRender(true);
    });

    // 2. Interest Rate
    const detInt = document.getElementById('detInterestRate');
    const sldInt = document.getElementById('sliderInterestRate');
    detInt.addEventListener('input', () => {
      const v = parseNum(detInt.value);
      if (!isNaN(v) && v >= 0 && v <= 15) {
        state.details.interestRate = CFCalculator.round2(v);
        sldInt.value = String(clamp(state.details.interestRate, 0, 5));
        recalculateAndRender(true);
      }
    });
    detInt.addEventListener('blur', () => {
      detInt.value = String(CFCalculator.round1(state.details.interestRate));
    });
    sldInt.addEventListener('input', () => {
      state.details.interestRate = Number(sldInt.value);
      detInt.value = String(state.details.interestRate);
      recalculateAndRender(true);
    });

    // 3. Loan Period
    const detLoan = document.getElementById('detLoanPeriod');
    const sldLoan = document.getElementById('sliderLoanPeriod');
    detLoan.addEventListener('input', () => {
      const v = parseNum(detLoan.value);
      if (!isNaN(v) && v >= 1 && v <= 50) {
        state.details.loanPeriod = Math.round(v);
        sldLoan.value = String(state.details.loanPeriod);
        recalculateAndRender(true);
      }
    });
    detLoan.addEventListener('blur', () => {
      detLoan.value = String(state.details.loanPeriod);
    });
    sldLoan.addEventListener('input', () => {
      state.details.loanPeriod = Number(sldLoan.value);
      detLoan.value = String(state.details.loanPeriod);
      recalculateAndRender(true);
    });

    // 4. Occupancy Rate
    const detOcc = document.getElementById('detOccupancyRate');
    const sldOcc = document.getElementById('sliderOccupancyRate');
    detOcc.addEventListener('input', () => {
      const v = parseNum(detOcc.value);
      if (!isNaN(v) && v >= 0 && v <= 100) {
        state.details.occupancyRate = Math.round(v);
        sldOcc.value = String(state.details.occupancyRate);
        recalculateAndRender(true);
      }
    });
    detOcc.addEventListener('blur', () => {
      detOcc.value = String(state.details.occupancyRate);
    });
    sldOcc.addEventListener('input', () => {
      state.details.occupancyRate = Number(sldOcc.value);
      detOcc.value = String(state.details.occupancyRate);
      recalculateAndRender(true);
    });

    // 5. Property Price in Details (maintains estimated annual income -> updates gross return)
    const detPrice = document.getElementById('detPropertyPrice');
    detPrice.addEventListener('input', () => {
      const v = parseNum(detPrice.value);
      if (!isNaN(v) && v >= 0 && v <= 999999) {
        const oldEstIncome = CFCalculator.calcEstimatedAnnualIncome(
          state.property.price,
          state.property.gross
        );
        state.property.price = Math.round(v);
        const denom = state.property.price > 0 ? state.property.price : 1;
        state.property.gross = CFCalculator.round2((oldEstIncome / denom) * 100);
        if (state.details.buildingPrice > state.property.price) {
          state.details.buildingPrice = state.property.price;
        }
        syncPropertyInputsFromState();
        recalculateAndRender(true);
      }
    });
    detPrice.addEventListener('blur', () => {
      detPrice.value = String(state.property.price);
    });

    // 6. Building Price
    const detBldg = document.getElementById('detBuildingPrice');
    detBldg.addEventListener('input', () => {
      const v = parseNum(detBldg.value);
      if (!isNaN(v) && v >= 0) {
        state.details.buildingPrice = clamp(Math.round(v), 0, state.property.price);
        recalculateAndRender(true);
      }
    });
    detBldg.addEventListener('blur', () => {
      detBldg.value = String(state.details.buildingPrice);
    });

    // 7. Individual / Corporate
    document.querySelectorAll('input[name="corporateFlag"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        state.details.corporateFlag = radio.value === 'true';
        recalculateAndRender();
      });
    });

    // 8. Estimated Annual Income (updates gross return)
    const detEstInc = document.getElementById('detEstAnnualIncome');
    detEstInc.addEventListener('input', () => {
      const v = parseNum(detEstInc.value);
      if (!isNaN(v) && v >= 0 && v <= 99999) {
        const denom = state.property.price > 0 ? state.property.price : 1;
        state.property.gross = CFCalculator.round2((v / denom) * 100);
        syncPropertyInputsFromState();
        recalculateAndRender(true);
      }
    });
    detEstInc.addEventListener('blur', () => {
      detEstInc.value = String(
        CFCalculator.calcEstimatedAnnualIncome(state.property.price, state.property.gross)
      );
    });

    // 9. Rent Change Rate & Tax Rate
    document.getElementById('detRentChangeRate').addEventListener('change', (e) => {
      state.details.rentChangeRate = Number(e.target.value);
      recalculateAndRender();
    });
    document.getElementById('detTaxRate').addEventListener('change', (e) => {
      state.details.taxRate = Number(e.target.value);
      recalculateAndRender();
    });

    // 10. Fixed City Tax, Other Cost, Admin Cost Rate, Repair Cost Rate
    const bindSimpleNum = (id, key, min, max, isFloat) => {
      const el = document.getElementById(id);
      el.addEventListener('input', () => {
        const v = parseNum(el.value);
        if (!isNaN(v) && v >= min && v <= max) {
          state.details[key] = isFloat ? CFCalculator.round1(v) : Math.round(v);
          recalculateAndRender(true);
        }
      });
      el.addEventListener('blur', () => {
        el.value = String(state.details[key]);
      });
    };

    bindSimpleNum('detFixedCityTax', 'fixedCityTax', 0, 9999, false);
    bindSimpleNum('detOtherCost', 'otherCost', 0, 9999, false);
    bindSimpleNum('detAdminCostRate', 'adminCostRate', 0, 100, true);
    bindSimpleNum('detRepairCostRate', 'repairCostRate', 0, 100, true);

    // 11. Add Repair
    document.getElementById('btnAddRepair').addEventListener('click', () => {
      if (state.details.extRepairs.length >= 5) return;
      const maxYear = state.details.extRepairs.reduce(
        (m, r) => Math.max(m, Number(r.year) || 1),
        1
      );
      const lastCost =
        state.details.extRepairs[state.details.extRepairs.length - 1]?.cost ??
        Math.round(state.property.area || 50);
      state.details.extRepairs.push({
        id: nextRepairId++,
        year: Math.min(maxYear + 10, 50),
        cost: lastCost,
      });
      renderRepairList();
      recalculateAndRender();
    });

    // 12. Reset Details
    document.getElementById('btnResetDetails').addEventListener('click', () => {
      if (!confirm('詳細条件（自己資金・金利・ローン期間・諸経費・大規模修繕等）を目安値にリセットしますか？')) {
        return;
      }
      state.details = CFCalculator.createDefaultDetails(state.property);
      nextRepairId = 2;
      renderRepairList();
      recalculateAndRender();
      showToast('詳細条件を目安値にリセットしました');
    });
  }

  // ---------------------------------------------------------------------------
  // CSV Export
  // ---------------------------------------------------------------------------
  function exportCsv() {
    if (!lastResult) return;
    const p = state.property;
    const d = state.details;
    const structName = CFCalculator.getStructureLabel(p.structure);

    const lines = [];
    lines.push('不動産投資CFシミュレーション 計算結果（50年間）');
    lines.push(
      `物件価格,${p.price}万円,表面利回り,${p.gross}%,構造,${structName},築年数,${p.elapsed}年,建物面積,${p.area}㎡`
    );
    lines.push(
      `自己資金,${d.ownFunds}万円,金利,${d.interestRate}%,ローン期間,${d.loanPeriod}年,入居率,${d.occupancyRate}%,購入形態,${d.corporateFlag ? '法人' : '個人'}`
    );
    lines.push('');
    lines.push(
      '経過年数,築年数,実質年間収入(万円),年間経費(万円),大規模修繕(万円),ローン返済額(万円),返済元金(万円),返済利息(万円),ローン残債(万円),減価償却費(万円),所得・法人税(万円),支出合計(万円),税引後CF(万円),累計CF(万円),想定売却額(万円),売却時税金(万円),売却時累計CF(万円),イベント'
    );

    lastResult.rows.forEach((r) => {
      lines.push(
        [
          `${r.year}年目`,
          `築${r.buildingAge}年`,
          CFCalculator.round1(r.income),
          CFCalculator.round1(r.annualCost),
          Math.round(r.extRepairCost),
          CFCalculator.round1(r.loanRepayment),
          CFCalculator.round1(r.principal),
          CFCalculator.round1(r.interest),
          CFCalculator.round1(r.remainingDebt),
          CFCalculator.round1(r.depreciation),
          CFCalculator.round1(r.incomeTax),
          CFCalculator.round1(r.spending),
          CFCalculator.round1(r.cashflow),
          CFCalculator.round1(r.cumulative),
          CFCalculator.round1(r.sale),
          CFCalculator.round1(r.saleTax),
          CFCalculator.round1(r.total),
          `"${r.events.join(' / ')}"`,
        ].join(',')
      );
    });

    const csv = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cf_simulation_${p.price}man_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('50年分のCSVファイルを出力しました');
  }

  // ---------------------------------------------------------------------------
  // Saved Properties Modal
  // ---------------------------------------------------------------------------
  function openSavedModal(focusInput = false) {
    const modal = document.getElementById('savedModal');
    const input = document.getElementById('saveNameInput');
    const structLabel = CFCalculator.getStructureLabel(state.property.structure);
    input.value = `${structLabel} ${fmtInt(state.property.price)}万 / ${state.property.gross}% (築${state.property.elapsed}年)`;
    renderSavedList();
    modal.classList.add('open');
    if (focusInput) {
      input.focus();
      input.select();
    }
  }

  function closeSavedModal() {
    document.getElementById('savedModal').classList.remove('open');
  }

  function renderSavedList() {
    const container = document.getElementById('savedList');
    const list = getSavedList();

    if (list.length === 0) {
      container.innerHTML =
        '<div style="text-align:center;color:var(--text-subtle);padding:20px 8px;font-size:13px;">保存された物件はまだありません。<br>上の入力欄に名前を付けて「保存する」を押すと、複数物件を比較できます。</div>';
      return;
    }

    container.innerHTML = '';
    list.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'save-item';

      const p = item.state.property;
      const d = item.state.details;
      const info = document.createElement('div');
      info.className = 'save-item-info';
      info.innerHTML = `
        <div class="save-item-name">${escapeHtml(item.name)}</div>
        <div class="save-item-meta">
          ${fmtInt(p.price)}万 / ${p.gross}% / ${CFCalculator.getStructureLabel(p.structure)} / 築${p.elapsed}年 / 自己資金${fmtInt(d.ownFunds)}万・金利${d.interestRate}%・${d.loanPeriod}年
          <br>保存日時: ${escapeHtml(item.savedAt)}
        </div>
      `;

      const actions = document.createElement('div');
      actions.className = 'save-item-actions';

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn btn-primary btn-sm';
      loadBtn.textContent = '読込';
      loadBtn.addEventListener('click', () => {
        state = JSON.parse(JSON.stringify(item.state));
        syncPropertyInputsFromState();
        renderRepairList();
        recalculateAndRender();
        closeSavedModal();
        showToast(`「${item.name}」を読み込みました`);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger-ghost';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => {
        const nextList = getSavedList();
        nextList.splice(index, 1);
        setSavedList(nextList);
        renderSavedList();
        showToast('保存データを削除しました');
      });

      actions.appendChild(loadBtn);
      actions.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(actions);
      container.appendChild(row);
    });
  }

  function saveCurrentToList() {
    const input = document.getElementById('saveNameInput');
    const name = input.value.trim() || `物件 ${new Date().toLocaleDateString('ja-JP')}`;
    const list = getSavedList();
    list.unshift({
      id: Date.now(),
      name,
      savedAt: new Date().toLocaleString('ja-JP'),
      state: JSON.parse(JSON.stringify(state)),
    });
    setSavedList(list);
    renderSavedList();
    showToast(`「${name}」を保存しました`);
  }

  // ---------------------------------------------------------------------------
  // Tooltips & Accordions
  // ---------------------------------------------------------------------------
  function bindTooltips() {
    const popover = document.getElementById('tooltipPopover');
    let activeBtn = null;

    function showTooltip(btn) {
      const text = btn.getAttribute('data-help');
      if (!text) return;
      popover.textContent = text;
      popover.classList.add('visible');
      activeBtn = btn;

      const rect = btn.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      let top = rect.bottom + 8;
      let left = rect.left - popRect.width / 2 + rect.width / 2;

      if (left < 10) left = 10;
      if (left + popRect.width > window.innerWidth - 10) {
        left = window.innerWidth - popRect.width - 10;
      }
      if (top + popRect.height > window.innerHeight - 10) {
        top = rect.top - popRect.height - 8;
      }

      popover.style.top = `${Math.max(8, top)}px`;
      popover.style.left = `${left}px`;
    }

    function hideTooltip() {
      popover.classList.remove('visible');
      activeBtn = null;
    }

    document.querySelectorAll('.help-btn').forEach((btn) => {
      btn.addEventListener('mouseenter', () => showTooltip(btn));
      btn.addEventListener('mouseleave', () => hideTooltip());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (activeBtn === btn && popover.classList.contains('visible')) {
          hideTooltip();
        } else {
          showTooltip(btn);
        }
      });
    });

    document.addEventListener('click', hideTooltip);
    window.addEventListener('scroll', hideTooltip, { passive: true });
  }

  function bindAccordions() {
    const tableHeader = document.getElementById('tableAccordionHeader');
    const tableBody = document.getElementById('tableBodyWrapper');
    const tableToggle = document.getElementById('tableToggleText');

    tableHeader.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const isOpen = tableBody.style.display !== 'none';
      tableBody.style.display = isOpen ? 'none' : 'block';
      tableToggle.textContent = isOpen ? '▼ 展開して見る' : '▲ 折りたたむ';
    });

    const formulaHeader = document.getElementById('formulaAccordionHeader');
    const formulaBody = document.getElementById('formulaBodyWrapper');
    const formulaToggle = document.getElementById('formulaToggleText');

    formulaHeader.addEventListener('click', () => {
      const isOpen = formulaBody.style.display !== 'none';
      formulaBody.style.display = isOpen ? 'none' : 'block';
      formulaToggle.textContent = isOpen ? '▼ 計算式を見る' : '▲ 折りたたむ';
    });

    // Anchor jump auto-opens formula section
    document.querySelectorAll('a[href="#formulaSection"]').forEach((a) => {
      a.addEventListener('click', () => {
        formulaBody.style.display = 'block';
        formulaToggle.textContent = '▲ 折りたたむ';
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  function init() {
    populateSelects();

    state = loadAutosave() || createInitialState();
    syncPropertyInputsFromState();
    renderRepairList();
    updateSavedCountBadge();

    // Primary simulate button & Enter key in basic inputs
    document.getElementById('btnSimulate').addEventListener('click', applyPropertyForm);
    ['propPrice', 'propGross', 'propArea'].forEach((id) => {
      document.getElementById(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyPropertyForm();
      });
    });

    // Preset chips
    document.querySelectorAll('.preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => applyPreset(chip.getAttribute('data-preset')));
    });

    // Chart range buttons (35y / 50y)
    document.querySelectorAll('.seg-btn[data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.seg-btn[data-range]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        chartRangeYears = Number(btn.getAttribute('data-range')) || 35;
        if (lastResult) renderChart(lastResult);
      });
    });

    // CSV buttons
    document.getElementById('btnExportCsvTop').addEventListener('click', exportCsv);
    document.getElementById('btnExportCsvTable').addEventListener('click', (e) => {
      e.stopPropagation();
      exportCsv();
    });

    // Saved modal controls
    document.getElementById('btnOpenSaved').addEventListener('click', () => openSavedModal(false));
    document.getElementById('btnQuickSave').addEventListener('click', () => openSavedModal(true));
    document.getElementById('btnCloseSaved').addEventListener('click', closeSavedModal);
    document.getElementById('savedModal').addEventListener('click', (e) => {
      if (e.target.id === 'savedModal') closeSavedModal();
    });
    document.getElementById('btnConfirmSave').addEventListener('click', saveCurrentToList);
    document.getElementById('saveNameInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveCurrentToList();
    });

    bindDetailControls();
    bindTooltips();
    bindAccordions();

    // Initial calculation & render
    recalculateAndRender();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
