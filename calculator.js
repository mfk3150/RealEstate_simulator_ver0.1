/**
 * 不動産投資 キャッシュフロー計算エンジン
 * 50年間の税引後キャッシュフロー・減価償却・ローン残債・売却時手残りを算出
 */
(function (global) {
  'use strict';

  const STRUCTURES = {
    2: { label: 'RC造', legalYears: 47, unitPrice: 27.7 },
    1: { label: 'SRC造', legalYears: 47, unitPrice: 43.4 },
    3: { label: '鉄骨造', legalYears: 34, unitPrice: 24.1 },
    6: { label: '軽量鉄骨造', legalYears: 19, unitPrice: 24.1 },
    4: { label: '木造', legalYears: 22, unitPrice: 17.6 },
  };

  function round1(num) {
    if (typeof num !== 'number' || isNaN(num)) return 0;
    return Math.round(num * 10) / 10;
  }

  function round2(num) {
    if (typeof num !== 'number' || isNaN(num)) return 0;
    return Math.round(num * 100) / 100;
  }

  function getLegalDuration(structure) {
    const info = STRUCTURES[Number(structure)];
    return info ? info.legalYears : 47;
  }

  function getUnitPrice(structure) {
    const info = STRUCTURES[Number(structure)];
    return info ? info.unitPrice : 27.7;
  }

  function getStructureLabel(structure) {
    const info = STRUCTURES[Number(structure)];
    return info ? info.label : 'RC造';
  }

  /** 法人売却時の実効税率目安 */
  function getCorporateSaleTaxRate(taxableIncome) {
    if (taxableIncome <= 400) return 0.28;
    if (taxableIncome <= 800) return 0.29;
    return 0.35;
  }

  /** 個人売却時の譲渡所得税率（5年以内：短期約40%、5年超：長期約20%） */
  function getIndividualSaleTaxRate(holdingYear) {
    return holdingYear <= 5 ? 0.4 : 0.2;
  }

  /** 元利均等返済額（PMT） */
  function calcPMT(rate, periods, principal) {
    if (periods <= 0 || principal <= 0) return 0;
    if (rate === 0) return principal / periods;
    const factor = Math.pow(1 + rate, periods);
    return (rate * principal * factor) / (factor - 1);
  }

  /** 残存耐用年数 */
  function calcRemainingYears(structure, elapsedYears) {
    const rem = getLegalDuration(structure) - Number(elapsedYears || 0);
    return rem >= 0 ? rem : 0;
  }

  /** 中古資産の減価償却期間（簡便法） */
  function calcDepreciationYears(structure, elapsedYears) {
    const elapsed = Number(elapsedYears || 0);
    const rem = calcRemainingYears(structure, elapsed);
    const years =
      rem > 0
        ? Math.floor(rem + elapsed * 0.2)
        : Math.floor(getLegalDuration(structure) * 0.2);
    return Math.max(years, 2);
  }

  /** 建物価格の目安を自動計算（国税庁 標準建築価額ベース） */
  function calcDefaultBuildingPrice(propertyPrice, structure, buildingArea, elapsedYears) {
    const legal = getLegalDuration(structure);
    const unit = getUnitPrice(structure);
    const area = Number(buildingArea || 0);
    const elapsed = Number(elapsedYears || 0);
    const rem = calcRemainingYears(structure, elapsed);

    let estimated;
    if (legal < elapsed) {
      estimated = Math.round((unit * area * legal * 0.2) / legal);
    } else {
      estimated = Math.round((unit * area * (rem + elapsed * 0.2)) / legal);
    }
    return estimated > propertyPrice ? propertyPrice : Math.max(estimated, 0);
  }

  /** ローン期間の目安を自動計算 */
  function calcDefaultLoanPeriod(structure, elapsedYears) {
    const rem = calcRemainingYears(structure, elapsedYears);
    return rem < 10 ? 10 : rem;
  }

  /** 想定年間家賃収入 */
  function calcEstimatedAnnualIncome(propertyPrice, grossReturn) {
    const p = propertyPrice > 0 ? propertyPrice : 1;
    return Math.round(p * grossReturn * 0.01);
  }

  /** 購入諸費用（物件価格の7%） */
  function calcPurchaseExpense(propertyPrice) {
    return propertyPrice * 0.07;
  }

  /** 購入総額（物件価格＋購入諸費用） */
  function calcPurchaseTotal(propertyPrice) {
    return Math.round(propertyPrice * 1.07);
  }

  /** 借入額 */
  function calcDebt(propertyPrice, ownFunds) {
    const res = propertyPrice * 1.07 - ownFunds;
    return res > 0 ? res : 0;
  }

  /** 物件基本情報から詳細設定の初期目安値を一括生成 */
  function createDefaultDetails(property) {
    const price = Number(property.price) || 0;
    const gross = Number(property.gross) || 0;
    const structure = Number(property.structure) || 2;
    const elapsed = Number(property.elapsed) || 0;
    const area = Number(property.area) || 0;

    const estIncome = calcEstimatedAnnualIncome(price, gross);

    return {
      ownFunds: Math.round(price * 0.2),
      interestRate: 2.0, // %表記
      loanPeriod: calcDefaultLoanPeriod(structure, elapsed),
      occupancyRate: 90, // %表記
      buildingPrice: calcDefaultBuildingPrice(price, structure, area, elapsed),
      corporateFlag: false,
      rentChangeRate: -1.0, // %表記
      fixedCityTax: Math.round(estIncome / 12),
      adminCostRate: 5.0, // %表記
      repairCostRate: 5.0, // %表記
      otherCost: 0,
      taxRate: 30, // %表記
      extRepairs: [
        {
          id: 1,
          year: 12,
          cost: Math.round(area),
        },
      ],
    };
  }

  /**
   * 50年間のキャッシュフローシミュレーションを実行
   * @param {Object} state - { property, details }
   * @returns {Object} { meta, rows, summary }
   */
  function simulate(state) {
    const prop = state.property;
    const det = state.details;

    const propertyPrice = Number(prop.price) || 0;
    const grossReturn = Number(prop.gross) || 0;
    const structure = Number(prop.structure) || 2;
    const elapsedYears = Number(prop.elapsed) || 0;

    const ownFunds = Number(det.ownFunds) || 0;
    const interestRate = (Number(det.interestRate) || 0) / 100;
    const loanPeriod = Math.max(1, Number(det.loanPeriod) || 1);
    const occupancyRate = (Number(det.occupancyRate) || 0) / 100;
    const buildingPrice = Math.min(Math.max(Number(det.buildingPrice) || 0, 0), propertyPrice);
    const corporateFlag = Boolean(det.corporateFlag);
    const rentChangeRate = (Number(det.rentChangeRate) || 0) / 100;
    const fixedCityTax = Number(det.fixedCityTax) || 0;
    const adminCostRate = Number(det.adminCostRate) || 0;
    const repairCostRate = Number(det.repairCostRate) || 0;
    const otherCost = Number(det.otherCost) || 0;
    const taxRate = (Number(det.taxRate) || 0) / 100;
    const extRepairs = Array.isArray(det.extRepairs) ? det.extRepairs : [];

    const estAnnualIncome = calcEstimatedAnnualIncome(propertyPrice, grossReturn);
    const purchaseExpense = calcPurchaseExpense(propertyPrice);
    const purchaseTotal = calcPurchaseTotal(propertyPrice);
    const debt = calcDebt(propertyPrice, ownFunds);
    const annualLoanPMT = calcPMT(interestRate, loanPeriod, debt);
    const remainingYears = calcRemainingYears(structure, elapsedYears);
    const depreciationYears = calcDepreciationYears(structure, elapsedYears);
    const annualDepreciation = depreciationYears > 0 ? buildingPrice / depreciationYears : 0;

    // 初年度の目安年間経費（条件画面表示用）
    const baseAdminCost = round1((estAnnualIncome * adminCostRate) / 100 * occupancyRate);
    const baseRepairCost = round1((estAnnualIncome * repairCostRate) / 100 * occupancyRate);
    const basicAnnualCost = round1(fixedCityTax + baseAdminCost + baseRepairCost + otherCost);

    const years = 50;
    const rows = [];
    let remainingDebt = debt;
    let cumulative = 0;

    function getExtRepairCost(year) {
      let sum = 0;
      for (let k = 0; k < extRepairs.length; k++) {
        if (Number(extRepairs[k].year) === year) {
          sum += Number(extRepairs[k].cost) || 0;
        }
      }
      return sum;
    }

    for (let i = 0; i < years; i++) {
      const year = i + 1;

      // 単利ベースの家賃増減係数（最低0）
      const rentFactor = Math.max(1 + rentChangeRate * i, 0);
      // 実質年間家賃収入
      const income = occupancyRate * estAnnualIncome * rentFactor;

      // ローン返済・金利・元金・残債
      const loanRepayment = year <= loanPeriod ? annualLoanPMT : 0;
      const interestInRepayment = remainingDebt * interestRate;
      const principalInRepayment = year <= loanPeriod ? loanRepayment - interestInRepayment : 0;

      remainingDebt -= loanRepayment - interestInRepayment;
      if (year > loanPeriod && remainingDebt !== 0) {
        remainingDebt = 0;
      }
      const displayRemainingDebt = Math.abs(remainingDebt) < 0.0001 ? 0 : remainingDebt;

      // 年間経費
      const annualAdminCost = round1((income * adminCostRate) / 100);
      const annualRepairCost = round1((income * repairCostRate) / 100);
      const annualCost = fixedCityTax + annualAdminCost + annualRepairCost + otherCost;

      // 大規模修繕費
      const extRepairCost = getExtRepairCost(year);

      // 減価償却費
      const depreciationCost = year <= depreciationYears ? annualDepreciation : 0;

      // 税引前経費（初年度のみ購入諸費用を加算）
      const costBeforeTaxes =
        annualCost +
        extRepairCost +
        interestInRepayment +
        depreciationCost +
        (year === 1 ? purchaseExpense : 0);

      // 課税所得・所得/法人税
      const taxableIncome = income - costBeforeTaxes;
      const incomeTax = taxableIncome > 0 ? taxableIncome * taxRate : 0;

      // 支出合計
      const spending = annualCost + extRepairCost + loanRepayment + incomeTax;

      // 税引後CF & 累計CF
      const cashflow = income - spending;
      cumulative += cashflow;

      // 想定売却価格（土地分＝物件価格−建物価格を下限とする）
      const saleValue = Math.max(propertyPrice * rentFactor, propertyPrice - buildingPrice);

      // 売却時の課税所得・譲渡税
      const accumulatedDep =
        year * annualDepreciation <= buildingPrice ? year * annualDepreciation : buildingPrice;
      const taxableIncomeWhenSelling =
        saleValue * (1 - 0.03) -
        propertyPrice +
        accumulatedDep +
        (corporateFlag ? taxableIncome : 0);

      const saleTaxRate = corporateFlag
        ? getCorporateSaleTaxRate(taxableIncomeWhenSelling)
        : getIndividualSaleTaxRate(year);

      const saleTax =
        taxableIncomeWhenSelling > 0 ? taxableIncomeWhenSelling * saleTaxRate : 0;

      // 売却時累計CF
      const selloffCashflow =
        cumulative + saleValue * (1 - 0.03) - saleTax - remainingDebt - ownFunds;

      // イベント
      const events = [];
      if (year === loanPeriod) {
        events.push('ローン完済');
      }
      if (year === depreciationYears) {
        events.push('減価償却終了');
      }

      rows.push({
        year,
        buildingAge: elapsedYears + year,
        income,
        annualCost,
        extRepairCost,
        loanRepayment,
        principal: principalInRepayment,
        interest: interestInRepayment,
        remainingDebt: displayRemainingDebt,
        depreciation: depreciationCost,
        taxableIncome,
        incomeTax,
        spending,
        cashflow,
        cumulative,
        sale: saleValue,
        saleTax,
        total: selloffCashflow,
        events,
      });
    }

    // 大規模修繕イベントの付与
    extRepairs.forEach(function (rep) {
      const idx = Number(rep.year) - 1;
      if (idx >= 0 && idx < rows.length && (Number(rep.cost) || 0) > 0) {
        rows[idx].events.push('大規模修繕');
      }
    });

    // 最適売却年（売却時累計CFが最大になる年）
    let bestExit = rows[0];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].total > bestExit.total) {
        bestExit = rows[i];
      }
    }

    // 累計CFがプラス転換する年（デッドクロス等の参考に）
    const firstPositiveCumYear = rows.find((r) => r.cumulative > 0)?.year || null;

    return {
      meta: {
        estAnnualIncome,
        purchaseExpense,
        purchaseTotal,
        debt,
        annualLoanPMT,
        remainingYears,
        depreciationYears,
        annualDepreciation,
        basicAnnualCost,
      },
      rows,
      summary: {
        year1CF: rows[0].cashflow,
        year1Income: rows[0].income,
        year1Spending: rows[0].spending,
        annualLoanRepayment: annualLoanPMT,
        loanPeriod,
        debt,
        cum10: rows[9].cumulative,
        sale10: rows[9].total,
        cum20: rows[19].cumulative,
        cum30: rows[29].cumulative,
        bestExitYear: bestExit.year,
        bestExitTotal: bestExit.total,
        bestExitSalePrice: bestExit.sale,
        depreciationYears,
        annualDepreciation,
        firstPositiveCumYear,
      },
    };
  }

  global.CFCalculator = {
    STRUCTURES,
    round1,
    round2,
    getLegalDuration,
    getUnitPrice,
    getStructureLabel,
    calcPMT,
    calcRemainingYears,
    calcDepreciationYears,
    calcDefaultBuildingPrice,
    calcDefaultLoanPeriod,
    calcEstimatedAnnualIncome,
    calcPurchaseExpense,
    calcPurchaseTotal,
    calcDebt,
    createDefaultDetails,
    simulate,
  };
})(window);
