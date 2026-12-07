/**
 * Runner Pulse Analytics - Main Application Controller
 * 整合 Task T-01 ~ T-06 需求優化版
 * 1. KPI 改為 2026 年度里程 (YTD)
 * 2. 訓練日誌嚴格由最新一筆往前倒序排列
 * 3. 完整 Jack Daniels 7 大強度分類體系 (E, M, T, I, R, RACE, TEST) 與分段配速對標
 */

import { APP_CONFIG } from './config.js?v=2.2.3';
import { sheetsService, DataSourceStatus } from './services/sheetsService.js?v=2.2.7';
import { storageService } from './services/storageService.js?v=2.2.3';
import { weatherService, TAIWAN_CITIES } from './services/weatherService.js?v=2.2.3';
import { formatDate, formatDuration, formatPace, parsePace, getActivityYear } from './utils/formatters.js';
import { getActivityTimestamp, classifyWorkoutType } from './utils/activityParser.js?v=2.2.7';
import { calcVDOT, extractVDOTMilestones, getVDOTPredictions } from './utils/vdotCalc.js';
import { calcWeatherAdjustment } from './utils/weatherCalc.js';
import {
  calculateACWR,
  calculateAerobicDecoupling,
  extractDecouplingTrend,
  calculateFitnessFreshness
} from './utils/physiologyCalc.js?v=2.2.5';
import {
  extractDistancePodiums,
  extractAllTimeBests,
  buildYearlyHeatmapData,
  extractTimeMachineWeeks
} from './utils/careerCalc.js?v=2.2.3';
import { 
  calculateHeartRateDistribution, 
  ZONE_DEFINITIONS,
  computeZoneThresholds,
  getDynamicZoneDefinitions,
  computeZoneBenchmarkCards,
  filterActivitiesByPeriod, 
  getLatestTwoMonths 
} from './utils/zoneCalc.js';
import {
  aggregateWeeklyVolume,
  calculateWorkoutTypeBreakdown,
  calculateMonthlyCumulativeComparison,
  buildWeeklyTrainingLog,
  WORKOUT_TYPE_CONFIG
} from './utils/weeklyVolumeCalc.js?v=2.2.6';
import {
  filterScheduleByScope,
  evaluateScheduleItem,
  calculateScheduleSummary,
  detectTargetMilestone,
  SCHEDULE_STATUS
} from './utils/scheduleCalc.js';

class AppController {
  constructor() {
    this.currentView = 'dashboard';
    this.activeLogFilter = 'ALL';
    this.searchQuery = '';
    this.logsCurrentPage = 1;
    this.logsPageSize = 15;
    this.weeklyRange = '12weeks'; // '8weeks' | '12weeks' | '2026' | 'all'
    this.weeklyLogMetric = 'distance'; // 'distance' | 'duration' | 'load'
    this.weeklyLogFilter = 'ALL'; // 'ALL' | 'EASY' | 'MARATHON' | 'THRESHOLD' | 'INTERVAL' | 'REPETITION' | 'RACE' | 'TEST'
    this.weeklyLogExpandedYear = null;
    this.weeklyLogObserver = null;
    this.scheduleScope = 'current_and_next'; // 'current_and_next' | 'current_month' | 'next_month' | 'all'
    this.dashWeeklyChartInstance = null;
    this.dashMonthlyCompChartInstance = null;
    this.modalSplitsChartInstance = null;
    this.dashVdotChartInstance = null;
    this.fullVdotChartInstance = null;
    this.dashHrChartInstance = null;
    this.decouplingChartInstance = null;
    this.careerHeatmapYear = null;
    this.fitnessRange = '6m';
    this.fitnessMode = 'points';
    this.fitnessShow = { ctl: true, atl: true, tsb: true };
    this.fitnessChartInstance = null;
    this.fullHrBarChartInstance = null;
    this.fullHrDoughnutChartInstance = null;
    this.prevMonthHrChartInstance = null;
    this.currMonthHrChartInstance = null;
    this.data = {
      logs: [],
      zones: [],
      schedule: [],
      status: DataSourceStatus.LOADING,
      lastSync: null,
      rawCounts: {}
    };

    this.runnerProfile = storageService.getRunnerProfile();

    this.dom = {
      sidebar: document.getElementById('appSidebar'),
      sidebarToggle: document.getElementById('btnSidebarToggle'),
      sidebarBackdrop: document.getElementById('sidebarBackdrop'),
      navButtons: document.querySelectorAll('.nav-item'),
      pageTitle: document.getElementById('pageTitle'),
      pageContent: document.getElementById('pageContent'),
      contentLoader: document.getElementById('contentLoader'),
      dataSourceStatus: document.getElementById('dataSourceStatus'),
      btnRefreshData: document.getElementById('btnRefreshData'),
      toastContainer: document.getElementById('toastContainer'),
      systemAlertContainer: document.getElementById('systemAlertContainer'),
      sidebarAthleteName: document.getElementById('sidebarAthleteName'),
      sidebarVdotBadge: document.getElementById('sidebarVdotBadge'),
      sidebarLthrBadge: document.getElementById('sidebarLthrBadge'),
      btnOpenSettingsSidebar: document.getElementById('btnOpenSettingsSidebar'),
      btnOpenSettingsHeader: document.getElementById('btnOpenSettingsHeader'),
      runnerSettingsModal: document.getElementById('runnerSettingsModal'),
      btnCloseSettingsModal: document.getElementById('btnCloseSettingsModal'),
      btnCancelSettings: document.getElementById('btnCancelSettings'),
      btnResetSettings: document.getElementById('btnResetSettings'),
      runnerSettingsForm: document.getElementById('runnerSettingsForm'),
      inputRunnerName: document.getElementById('inputRunnerName'),
      inputRunnerVdot: document.getElementById('inputRunnerVdot'),
      inputRunnerLthr: document.getElementById('inputRunnerLthr'),
      inputRunnerMaxHr: document.getElementById('inputRunnerMaxHr'),
      inputRunnerLocation: document.getElementById('inputRunnerLocation'),
      previewBadgesGrid: document.getElementById('previewBadgesGrid'),
      settingsAlertContainer: document.getElementById('settingsAlertContainer'),
      vdotPaceHint: document.getElementById('vdotPaceHint'),
      lapSplitsModal: document.getElementById('lapSplitsModal'),
      modalTitle: document.getElementById('modalActivityTitle'),
      modalMeta: document.getElementById('modalActivityMeta'),
      modalSplitsContent: document.getElementById('modalSplitsContent'),
      btnCloseModal: document.getElementById('btnCloseModal'),
      btnModalCloseAction: document.getElementById('btnModalCloseAction'),
      dataSourceModal: document.getElementById('dataSourceModal'),
      btnCloseDataSourceModal: document.getElementById('btnCloseDataSourceModal'),
      btnCancelDataSourceModal: document.getElementById('btnCancelDataSourceModal'),
      btnRetryDataSourceModal: document.getElementById('btnRetryDataSourceModal'),
      dataSourceModalContent: document.getElementById('dataSourceModalContent')
    };
  }

  /**
   * 初始化系統環境與載入資料
   */
  async init() {
    console.info('[App] Runner Pulse Analytics 初始化中...');
    window.showToast = (msg, type, duration) => this.showToast(msg, type, duration);

    // 自動清理舊版快取 (確保手機與電腦皆載入最新雙表融合規格)
    try {
      const cachedZones = storageService.get(APP_CONFIG.CACHE.KEYS.ZONES);
      if (cachedZones && Array.isArray(cachedZones)) {
        const isOutdated = cachedZones.some(z => z.zone === 'Zone' || !z.rpe || z.zone === 'undefined');
        if (isOutdated) {
          console.info('[Cache] 偵測到舊版區間快取，自動清除以載入最新雙表規格');
          storageService.remove(APP_CONFIG.CACHE.KEYS.ZONES);
        }
      }
    } catch (e) {
      console.warn('[Cache] 快取檢驗跳過:', e);
    }

    this.updateAthleteSidebar();
    this.bindEvents();
    this.initModalEvents();
    this.initSettingsModalEvents();
    this.initDataSourceModalEvents();
    await this.loadApplicationData(false);
  }

  /**
   * 綁定使用者介面事件
   */
  bindEvents() {
    const toggleSidebar = (forceClose = false) => {
      if (!this.dom.sidebar) return;
      const willOpen = forceClose ? false : !this.dom.sidebar.classList.contains('open');
      this.dom.sidebar.classList.toggle('open', willOpen);
      if (this.dom.sidebarBackdrop) {
        this.dom.sidebarBackdrop.classList.toggle('active', willOpen);
      }
    };

    if (this.dom.sidebarToggle) {
      this.dom.sidebarToggle.addEventListener('click', () => toggleSidebar());
    }

    if (this.dom.sidebarBackdrop) {
      this.dom.sidebarBackdrop.addEventListener('click', () => toggleSidebar(true));
    }

    this.dom.navButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-view');
        this.switchView(targetView);
      });
    });

    if (this.dom.btnRefreshData) {
      this.dom.btnRefreshData.addEventListener('click', async () => {
        this.showToast('正在向 Google Sheets 請求最新訓練數據...', 'info', 2000);
        await this.loadApplicationData(true);
      });
    }
  }

  /**
   * 綁定 Modal 彈窗開關事件
   */
  initModalEvents() {
    const closeModal = () => {
      if (this.modalSplitsChartInstance) {
        this.modalSplitsChartInstance.destroy();
        this.modalSplitsChartInstance = null;
      }
      if (this.dom.lapSplitsModal) {
        this.dom.lapSplitsModal.classList.remove('open');
      }
    };

    if (this.dom.btnCloseModal) this.dom.btnCloseModal.addEventListener('click', closeModal);
    if (this.dom.btnModalCloseAction) this.dom.btnModalCloseAction.addEventListener('click', closeModal);
    if (this.dom.lapSplitsModal) {
      this.dom.lapSplitsModal.addEventListener('click', (e) => {
        if (e.target === this.dom.lapSplitsModal) closeModal();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.dom.lapSplitsModal?.classList.contains('open')) {
        closeModal();
      }
    });
  }

  /**
   * 更新側邊欄與頁首之跑者個人化資訊標籤
   */
  updateAthleteSidebar() {
    if (this.dom.sidebarAthleteName) {
      this.dom.sidebarAthleteName.textContent = this.runnerProfile.name || 'Tobby Runner';
    }
    if (this.dom.sidebarVdotBadge) {
      this.dom.sidebarVdotBadge.textContent = Number(this.runnerProfile.vdot).toFixed(1);
    }
    if (this.dom.sidebarLthrBadge) {
      this.dom.sidebarLthrBadge.textContent = this.runnerProfile.lthr;
    }
    const footerBaseEl = document.getElementById('footerBaselineText');
    if (footerBaseEl && this.data?.zonesMeta?.baselineCriterion) {
      footerBaseEl.textContent = `基準: ${this.data.zonesMeta.baselineCriterion}`;
    }
  }

  /**
   * 綁定跑者生理基準設定彈窗事件 (Task T-EXT-01)
   */
  initSettingsModalEvents() {
    const openModal = () => {
      if (!this.dom.runnerSettingsModal) return;
      if (this.dom.inputRunnerName) this.dom.inputRunnerName.value = this.runnerProfile.name || '';
      if (this.dom.inputRunnerVdot) this.dom.inputRunnerVdot.value = this.runnerProfile.vdot || 36.0;
      if (this.dom.inputRunnerLthr) this.dom.inputRunnerLthr.value = this.runnerProfile.lthr || 172;
      if (this.dom.inputRunnerMaxHr) this.dom.inputRunnerMaxHr.value = this.runnerProfile.maxHr || 196;
      if (this.dom.inputRunnerLocation) {
        const currentLoc = weatherService.getLocationSetting();
        this.dom.inputRunnerLocation.innerHTML = TAIWAN_CITIES.map(
          c => `<option value="${c.id}" ${c.id === currentLoc.cityId ? 'selected' : ''}>${c.name} (${c.lat.toFixed(2)}, ${c.lon.toFixed(2)})</option>`
        ).join('');
      }
      if (this.dom.settingsAlertContainer) {
        this.dom.settingsAlertContainer.innerHTML = '';
      }
      this.updateSettingsPreview();
      this.dom.runnerSettingsModal.classList.add('open');
      if (this.dom.inputRunnerName) this.dom.inputRunnerName.focus();
    };

    const closeModal = () => {
      if (this.dom.runnerSettingsModal) {
        this.dom.runnerSettingsModal.classList.remove('open');
      }
    };

    if (this.dom.btnOpenSettingsSidebar) {
      this.dom.btnOpenSettingsSidebar.addEventListener('click', openModal);
    }
    if (this.dom.btnOpenSettingsHeader) {
      this.dom.btnOpenSettingsHeader.addEventListener('click', openModal);
    }
    if (this.dom.btnCloseSettingsModal) {
      this.dom.btnCloseSettingsModal.addEventListener('click', closeModal);
    }
    if (this.dom.btnCancelSettings) {
      this.dom.btnCancelSettings.addEventListener('click', closeModal);
    }

    if (this.dom.runnerSettingsModal) {
      this.dom.runnerSettingsModal.addEventListener('click', (e) => {
        if (e.target === this.dom.runnerSettingsModal) closeModal();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.dom.runnerSettingsModal?.classList.contains('open')) {
        closeModal();
      }
    });

    // 即時預覽計算監聽 (Input events)
    ['inputRunnerVdot', 'inputRunnerLthr', 'inputRunnerMaxHr'].forEach(id => {
      const el = this.dom[id];
      if (el) {
        el.addEventListener('input', () => this.updateSettingsPreview());
      }
    });

    // 恢復預設值按鈕
    if (this.dom.btnResetSettings) {
      this.dom.btnResetSettings.addEventListener('click', () => {
        const def = storageService.resetRunnerProfile();
        if (this.dom.inputRunnerName) this.dom.inputRunnerName.value = def.name;
        if (this.dom.inputRunnerVdot) this.dom.inputRunnerVdot.value = def.vdot;
        if (this.dom.inputRunnerLthr) this.dom.inputRunnerLthr.value = def.lthr;
        if (this.dom.inputRunnerMaxHr) this.dom.inputRunnerMaxHr.value = def.maxHr;
        this.updateSettingsPreview();
        this.showSettingsAlert('已恢復系統預設值（尚未儲存，請點擊「儲存生理設定」按鈕生效）。', 'info');
      });
    }

    // 表單提交處理
    if (this.dom.runnerSettingsForm) {
      this.dom.runnerSettingsForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handleSettingsSubmit();
      });
    }
  }

  /**
   * 綁定資料來源連線診斷彈窗事件
   */
  initDataSourceModalEvents() {
    if (this.dom.dataSourceStatus) {
      this.dom.dataSourceStatus.addEventListener('click', () => this.openDataSourceModal());
    }

    const closeModal = () => {
      if (this.dom.dataSourceModal) {
        this.dom.dataSourceModal.classList.remove('open');
      }
    };

    if (this.dom.btnCloseDataSourceModal) {
      this.dom.btnCloseDataSourceModal.addEventListener('click', closeModal);
    }
    if (this.dom.btnCancelDataSourceModal) {
      this.dom.btnCancelDataSourceModal.addEventListener('click', closeModal);
    }
    if (this.dom.dataSourceModal) {
      this.dom.dataSourceModal.addEventListener('click', (e) => {
        if (e.target === this.dom.dataSourceModal) closeModal();
      });
    }

    if (this.dom.btnRetryDataSourceModal) {
      this.dom.btnRetryDataSourceModal.addEventListener('click', async () => {
        closeModal();
        this.showToast('正在嘗試連線 Google Sheets 即時資料庫...', 'info', 2500);
        await this.loadApplicationData(true);
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.dom.dataSourceModal?.classList.contains('open')) {
        closeModal();
      }
    });
  }

  /**
   * 開啟資料來源診斷彈窗並依當前狀態渲染內容
   */
  openDataSourceModal() {
    if (!this.dom.dataSourceModal || !this.dom.dataSourceModalContent) return;

    const isLive = this.data.status === DataSourceStatus.LIVE;
    const isCached = this.data.status === DataSourceStatus.CACHED;

    let statusBadge = '';
    let statusDesc = '';

    if (isLive) {
      statusBadge = `<span class="badge" style="background:rgba(0,242,254,0.15);color:var(--accent-cyan);border:1px solid rgba(0,242,254,0.3);padding:0.4rem 0.85rem;font-size:0.88rem;border-radius:20px;">🟢 Google Sheets 雲端即時連線成功</span>`;
      statusDesc = `
        <div style="margin-top:1rem;color:var(--text-secondary);font-size:0.88rem;line-height:1.7;">
          <p>恭喜！系統已成功連線您的 Google Sheets 試算表，當前共載入 <strong style="color:var(--accent-cyan);">${this.data.logs?.length || 0}</strong> 筆 Garmin 訓練活動。</p>
          <div style="margin-top:0.75rem;padding:0.6rem 0.8rem;background:var(--bg-secondary);border-radius:6px;border:1px solid var(--border-subtle);font-size:0.82rem;">
            <div>📅 最後同步時間：${this.data.lastSync ? this.data.lastSync.toLocaleString() : '剛剛'}</div>
            <div>📄 訓練日誌活動：${this.data.logs?.length || 0} 筆</div>
            <div>🎯 課表追蹤項目：${this.data.schedule?.length || 0} 週</div>
          </div>
        </div>
      `;
    } else if (isCached) {
      statusBadge = `<span class="badge" style="background:rgba(163,230,53,0.15);color:var(--accent-lime);border:1px solid rgba(163,230,53,0.3);padding:0.4rem 0.85rem;font-size:0.88rem;border-radius:20px;">🔵 本地快取資料 (Local Cache)</span>`;
      statusDesc = `
        <div style="margin-top:1rem;color:var(--text-secondary);font-size:0.88rem;line-height:1.7;">
          <p>系統目前使用瀏覽器本地快取的 Google Sheets 數據（快取有效期 1 小時以維持最速載入）。</p>
          <p style="font-size:0.82rem;color:var(--text-muted);margin-top:0.5rem;">若您剛剛在 Google 試算表新增了跑步紀錄，可點擊下方「🔄 立即重新連線」強制同步最新數據。</p>
        </div>
      `;
    } else {
      statusBadge = `<span class="badge" style="background:rgba(234,179,8,0.15);color:var(--accent-gold);border:1px solid rgba(234,179,8,0.3);padding:0.4rem 0.85rem;font-size:0.88rem;border-radius:20px;">🟡 目前處於 Mock Data (模擬展示模式)</span>`;
      statusDesc = `
        <div style="margin-top:0.85rem;color:var(--text-secondary);font-size:0.85rem;line-height:1.65;">
          <div style="background:rgba(255,107,74,0.1);border-left:3px solid var(--accent-orange);padding:0.65rem 0.85rem;border-radius:4px;margin-bottom:1rem;">
            <strong style="color:var(--accent-orange);display:block;margin-bottom:0.25rem;">❓ 為什麼會顯示模擬模式？</strong>
            瀏覽器有嚴格的跨來源安全性限制 (CORS)。當 Google 試算表尚未執行<strong>「發布到網路」</strong>時，瀏覽器會阻擋直接存取 CSV。系統為避免畫面空白，會自動切換為高擬真模擬數據備援。
          </div>

          <div style="background:var(--bg-card);border:1px solid var(--border-color);border-radius:8px;padding:0.9rem;margin-bottom:0.75rem;">
            <div style="font-weight:700;color:var(--text-primary);margin-bottom:0.6rem;display:flex;align-items:center;gap:0.35rem;font-size:0.9rem;">
              <span>⚡ 只要 1 分鐘！啟用 Google Sheets 雲端連線步驟：</span>
            </div>
            <ol style="margin:0;padding-left:1.25rem;color:var(--text-secondary);font-size:0.83rem;line-height:1.75;">
              <li>點擊左下角 <strong>「開啟 Google 試算表 &rarr;」</strong> 前往試算表</li>
              <li>點選頂部功能表 <strong>【檔案 (File)】</strong> ➔ <strong>【共用 (Share)】</strong> ➔ <strong>【發布到網路 (Publish to the web)】</strong></li>
              <li>在發布視窗中：選擇 <strong>【整份文件】</strong>，格式選擇 <strong>【逗號分隔值 (.csv)】</strong></li>
              <li>點擊 <strong>【發布 (Publish)】</strong> 按鈕並按下確定</li>
              <li>完成後回到本頁面，點擊下方 <strong>【🔄 立即重新連線】</strong>，即可立即載入真實 Garmin 訓練日誌！</li>
            </ol>
          </div>
        </div>
      `;
    }

    this.dom.dataSourceModalContent.innerHTML = `
      <div style="text-align:center;margin-bottom:0.5rem;">
        ${statusBadge}
      </div>
      ${statusDesc}
    `;

    this.dom.dataSourceModal.classList.add('open');
  }

  /**
   * 即時計算生理區間預覽
   */
  updateSettingsPreview() {
    const vdotVal = parseFloat(this.dom.inputRunnerVdot?.value) || 36.0;
    const lthrVal = parseInt(this.dom.inputRunnerLthr?.value, 10) || 172;
    const maxHrVal = parseInt(this.dom.inputRunnerMaxHr?.value, 10) || 196;

    // 更新 VDOT 預估 5K 配速提示
    if (this.dom.vdotPaceHint) {
      const pred = getVDOTPredictions(vdotVal);
      const pred5k = pred.racePredictions.find(p => p.event.includes('5K'));
      if (pred5k) {
        this.dom.vdotPaceHint.textContent = `推估 5K: ${pred5k.finishTime} (${pred5k.avgPace}/km)`;
      }
    }

    // 更新五大心率區間 Badge 預覽
    if (this.dom.previewBadgesGrid) {
      const defs = getDynamicZoneDefinitions({ lthr: lthrVal, maxHr: maxHrVal });
      this.dom.previewBadgesGrid.innerHTML = defs.map(d => `
        <div class="preview-zone-item" style="border-top: 2px solid ${d.color};">
          <div class="preview-zone-name" style="color: ${d.color};">${d.shortName}</div>
          <div class="preview-zone-range">${d.hrRange}</div>
          <div class="preview-zone-pct">${d.pctLTHR}</div>
        </div>
      `).join('');
    }
  }

  /**
   * 顯示設定彈窗專屬警示
   */
  showSettingsAlert(msg, type = 'danger') {
    if (!this.dom.settingsAlertContainer) return;
    this.dom.settingsAlertContainer.innerHTML = `
      <div class="alert alert-${type}" style="padding: 0.5rem 0.85rem; font-size: 0.82rem; margin-bottom: 0.75rem;">
        ${msg}
      </div>
    `;
  }

  /**
   * 處理生理設定表單儲存
   */
  handleSettingsSubmit() {
    const name = String(this.dom.inputRunnerName?.value || '').trim();
    const vdot = parseFloat(this.dom.inputRunnerVdot?.value);
    const lthr = parseInt(this.dom.inputRunnerLthr?.value, 10);
    const maxHr = parseInt(this.dom.inputRunnerMaxHr?.value, 10);

    // 商業邏輯檢核 (Validation Rules)
    if (!name) {
      this.showSettingsAlert('請填寫跑者姓名或代號！');
      if (this.dom.inputRunnerName) this.dom.inputRunnerName.focus();
      return;
    }
    if (isNaN(vdot) || vdot < 20 || vdot > 85) {
      this.showSettingsAlert('VDOT 跑力範圍必須介於 20.0 ~ 85.0 之間！');
      if (this.dom.inputRunnerVdot) this.dom.inputRunnerVdot.focus();
      return;
    }
    if (isNaN(lthr) || lthr < 100 || lthr > 220) {
      this.showSettingsAlert('乳酸門檻心率 (LTHR) 範圍必須介於 100 ~ 220 bpm 之間！');
      if (this.dom.inputRunnerLthr) this.dom.inputRunnerLthr.focus();
      return;
    }
    if (isNaN(maxHr) || maxHr < 120 || maxHr > 240) {
      this.showSettingsAlert('最大心率 (Max HR) 範圍必須介於 120 ~ 240 bpm 之間！');
      if (this.dom.inputRunnerMaxHr) this.dom.inputRunnerMaxHr.focus();
      return;
    }
    if (maxHr <= lthr) {
      this.showSettingsAlert(`最大心率 (${maxHr} bpm) 必須大於乳酸門檻心率 (${lthr} bpm)！`);
      if (this.dom.inputRunnerMaxHr) this.dom.inputRunnerMaxHr.focus();
      return;
    }

    const newProfile = { name, vdot, lthr, maxHr };
    const saved = storageService.saveRunnerProfile(newProfile);
    if (!saved) {
      this.showSettingsAlert('儲存至本機快取時發生錯誤，請檢查瀏覽器設定！');
      return;
    }

    if (this.dom.inputRunnerLocation) {
      const cityId = this.dom.inputRunnerLocation.value;
      const city = TAIWAN_CITIES.find(c => c.id === cityId);
      if (city) {
        weatherService.saveLocationSetting({
          cityId: city.id,
          name: city.name,
          lat: city.lat,
          lon: city.lon
        });
      }
    }

    this.runnerProfile = newProfile;
    this.updateAthleteSidebar();

    // 關閉 Modal
    if (this.dom.runnerSettingsModal) {
      this.dom.runnerSettingsModal.classList.remove('open');
    }

    // 全站提示成功訊息
    this.showAlert(`🎉 跑者生理基準已成功更新！ (VDOT: ${vdot.toFixed(1)}, LTHR: ${lthr} bpm, Max HR: ${maxHr} bpm)，全站數據已即時重算。`, 'success');

    // 即時重繪當前頁籤
    this.renderCurrentView();
  }

  /**
   * 開啟每公里分段 (Lap Splits) 彈窗與繪製配速/心率雙軸折線圖 (Task T-11)
   */
  openLapSplitsModal(activityId) {
    const act = (this.data.logs || []).find(item => item.activityId === String(activityId));
    if (!act) return;

    if (this.modalSplitsChartInstance) {
      this.modalSplitsChartInstance.destroy();
      this.modalSplitsChartInstance = null;
    }

    if (this.dom.modalTitle) {
      this.dom.modalTitle.textContent = `${act.activityName}`;
    }
    if (this.dom.modalMeta) {
      this.dom.modalMeta.innerHTML = `
        <span>日期: <strong>${formatDate(act.activityDate)}</strong></span> &bull; 
        <span>總距離: <strong style="color:var(--accent-cyan);">${act.distanceKm} km</strong></span> &bull; 
        <span>均速: <strong>${act.paceAvg}</strong></span> &bull; 
        <span>平均心率: <strong style="color:var(--accent-orange);">${act.hrAvg || '-'} bpm</strong></span>
      `;
    }

    if (this.dom.modalSplitsContent) {
      const splits = act.lapSplits || [];
      const weatherPanelHtml = `<div id="modalWeatherPanel" class="wx-modal-panel" style="margin-bottom:1.15rem; background:rgba(15,23,42,0.65); border:1px solid var(--border-color); border-radius:12px; padding:1rem 1.15rem;">
        <div style="display:flex; align-items:center; justify-content:space-between; color:var(--text-muted); font-size:0.84rem;">
          <span>🌡️ 正在載入訓練當下天氣與等效涼爽配速...</span>
        </div>
      </div>`;

      if (splits.length === 0) {
        this.dom.modalSplitsContent.innerHTML = `
          ${weatherPanelHtml}
          <div style="text-align: center; padding: 2.5rem 1rem; color: var(--text-muted);">
            <div style="font-size: 2.2rem; margin-bottom: 0.5rem;">⏱️</div>
            <div>此活動未記錄每公里分段細節資料。</div>
            <div style="font-size: 0.8rem; margin-top: 0.35rem;">原始備註: ${act.notes || '無備註'}</div>
          </div>
        `;
      } else {
        // 1. 計算進階分段統計極值
        const fastest = splits.reduce((min, s) => (s.paceSec > 0 && (!min || s.paceSec < min.paceSec)) ? s : min, splits[0]);
        const slowest = splits.reduce((max, s) => (s.paceSec > 0 && (!max || s.paceSec > max.paceSec)) ? s : max, splits[0]);
        const validHrs = splits.filter(s => s.hr > 0);
        const avgHr = validHrs.length > 0 ? Math.round(validHrs.reduce((sum, s) => sum + s.hr, 0) / validHrs.length) : (act.hrAvg || '-');
        const maxHr = validHrs.length > 0 ? Math.max(...validHrs.map(s => s.hrMax || s.hr)) : (act.hrMax || '-');

        // 2. 跑者配速策略判定 (負分段 Negative Split / 正分段 Positive Split / 均速 Even Split)
        let strategyTitle = '均速巡航 🎯';
        let strategyDesc = '前後半程配速均勻';
        if (splits.length >= 4) {
          const half = Math.floor(splits.length / 2);
          const firstHalf = splits.slice(0, half);
          const secondHalf = splits.slice(half);
          const p1 = firstHalf.reduce((sum, s) => sum + s.paceSec, 0) / firstHalf.length;
          const p2 = secondHalf.reduce((sum, s) => sum + s.paceSec, 0) / secondHalf.length;
          const deltaSec = Math.round(p2 - p1);
          if (deltaSec <= -4) {
            strategyTitle = '負分段 (Negative Split) 🚀';
            strategyDesc = `後半程每 km 加速 ${Math.abs(deltaSec)} 秒 (絕佳配速控管)`;
          } else if (deltaSec >= 4) {
            strategyTitle = '正分段 (Positive Split) ⚠️';
            strategyDesc = `後半程每 km 放慢 ${deltaSec} 秒 (體力衰退)`;
          } else {
            strategyTitle = '均速巡航 (Even Split) 🎯';
            strategyDesc = `前後半程配速差僅 ${Math.abs(deltaSec)} 秒 (高穩定度)`;
          }
        }

        // 3. 生成每公里分段卡片 (附帶與前一公里配速差 Delta)
        let cumulativeSeconds = 0;
        const splitsHtml = splits.map((s, idx) => {
          cumulativeSeconds += (s.paceSec || 0);
          const isHighHR = s.hr >= this.runnerProfile.lthr;
          const pz = s.paceZone || { label: 'E 輕鬆配速', badgeClass: 'badge-easy' };
          
          let deltaHtml = '';
          if (idx > 0) {
            const prevSec = splits[idx - 1].paceSec;
            const diff = s.paceSec - prevSec;
            if (diff < 0) {
              deltaHtml = `<span class="pace-delta-faster">⚡ 快 ${Math.abs(diff)}s</span>`;
            } else if (diff > 0) {
              deltaHtml = `<span class="pace-delta-slower">🐢 慢 ${diff}s</span>`;
            } else {
              deltaHtml = `<span style="font-size:0.72rem;color:var(--text-muted);">&bull; 持平</span>`;
            }
          }

          const lapDisplay = s.label || `${s.lap}k`;
          const breakBadge = s.breakNote ? `<span class="badge" style="background:rgba(234,179,8,0.15);color:var(--accent-gold);border:1px solid rgba(234,179,8,0.3);font-size:0.65rem;padding:0.1rem 0.35rem;">⏸️ ${s.breakNote}</span>` : '';
          const cadenceText = s.cadence ? `<span style="font-size:0.7rem;color:var(--text-muted);">&bull; 步頻 ${s.cadence}</span>` : '';

          return `
            <div class="split-card">
              <div style="display: flex; align-items: center; gap: 0.85rem;">
                <span class="split-lap-num" style="font-size:${lapDisplay.length > 3 ? '0.95rem' : '1.1rem'};">${lapDisplay}</span>
                <div>
                  <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap:wrap;">
                    <span class="split-pace">${s.pace}</span>
                    <span class="badge ${pz.badgeClass}" style="font-size: 0.68rem; padding: 0.15rem 0.4rem;">${pz.label}</span>
                    ${breakBadge}
                  </div>
                  <div style="display:flex; align-items:center; gap:0.4rem; margin-top:0.15rem;">
                    <span style="font-size: 0.72rem; color: var(--text-muted);">${s.paceSec}s/km</span>
                    ${deltaHtml}
                    ${cadenceText}
                  </div>
                </div>
              </div>
              <div class="split-metrics">
                <span class="split-hr" style="color: ${isHighHR ? 'var(--accent-danger)' : 'var(--accent-orange)'};">
                  ${s.hr > 0 ? (s.hrMax ? `${s.hr} / ${s.hrMax} bpm` : `${s.hr} bpm`) : '-'}
                </span>
                <span style="font-size: 0.72rem; color: var(--text-muted);">
                  ${isHighHR ? '🔥 ≥ LTHR 門檻' : (s.hrMax ? '均 / 最高心率' : '有氧區間')}
                </span>
              </div>
            </div>
          `;
        }).join('');

        // 4. 生成分段資料表格 (Table View)
        let tableCumSec = 0;
        const tableRowsHtml = splits.map((s, idx) => {
          const segSec = (!s.isTimeBased && s.distanceKm && s.distanceKm > 0)
            ? Math.round((s.paceSec || 0) * s.distanceKm)
            : (s.paceSec || 0);
          tableCumSec += segSec;
          const isHighHR = s.hr >= this.runnerProfile.lthr;
          const pz = s.paceZone || { label: 'E 輕鬆配速', badgeClass: 'badge-easy' };
          
          let deltaText = '-';
          if (idx > 0) {
            const diff = s.paceSec - splits[idx - 1].paceSec;
            deltaText = diff < 0 ? `▲ -${Math.abs(diff)}s (加速)` : diff > 0 ? `▼ +${diff}s (減速)` : '= 持平';
          }

          const breakBadge = s.breakNote ? `<span class="badge" style="background:rgba(234,179,8,0.15);color:var(--accent-gold);border:1px solid rgba(234,179,8,0.3);font-size:0.65rem;margin-left:0.35rem;">⏸️ ${s.breakNote}</span>` : '';

          return `
            <tr>
              <td><strong>第 ${s.lap} 組 (${s.label || s.lap + 'k'})</strong> ${breakBadge}</td>
              <td><code>${s.pace}/km</code></td>
              <td style="color:var(--text-muted);">${formatDuration(tableCumSec)}</td>
              <td><span style="color:${isHighHR ? 'var(--accent-danger)' : 'var(--accent-orange)'}; font-weight:700;">${s.hr > 0 ? (s.hrMax ? `${s.hr} / ${s.hrMax} bpm` : `${s.hr} bpm`) : '-'}</span></td>
              <td><span class="badge ${pz.badgeClass}" style="font-size:0.7rem;">${pz.label}</span></td>
              <td style="color:${deltaText.startsWith('▲') ? 'var(--accent-lime)' : deltaText.startsWith('▼') ? 'var(--accent-orange)' : 'var(--text-muted)'}; font-weight:600;">${deltaText}</td>
            </tr>
          `;
        }).join('');

        const isTimeRun = splits.some(s => s.isTimeBased);
        const fastestName = fastest.label || `${fastest.lap}k`;
        const slowestName = slowest.label || `${slowest.lap}k`;
        const decoupling = calculateAerobicDecoupling(act);
        const decouplingHtml = decoupling.valid ? `
          <div style="margin-bottom:1.15rem; background:rgba(15,23,42,0.55); border:1px solid ${decoupling.status.color}44; border-left:4px solid ${decoupling.status.color}; border-radius:10px; padding:0.75rem 1rem; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.75rem;">
            <div style="display:flex; align-items:center; gap:0.75rem; flex-wrap:wrap;">
              <span style="font-size:1.2rem;">💓</span>
              <div>
                <div style="font-size:0.82rem; font-weight:700; color:var(--text-primary);">
                  有氧解耦率 (Pa:HR Drift)：
                  <span style="color:${decoupling.status.color}; font-family:var(--font-mono); font-size:0.95rem;">${decoupling.decouplingPct > 0 ? '+' : ''}${decoupling.decouplingPct}%</span>
                  <span class="badge" style="margin-left:0.4rem; background:${decoupling.status.color}22; color:${decoupling.status.color}; border:1px solid ${decoupling.status.color}55; font-size:0.7rem;">
                    ${decoupling.status.icon} ${decoupling.status.label}
                  </span>
                </div>
                <div style="font-size:0.76rem; color:var(--text-muted); margin-top:0.2rem;">
                  前半均心率 <strong>${decoupling.hrFirst} bpm</strong> (EF ${decoupling.efFirst}) ➔ 後半均心率 <strong>${decoupling.hrSecond} bpm</strong> (EF ${decoupling.efSecond})
                </div>
              </div>
            </div>
            <div style="font-size:0.76rem; color:var(--text-secondary); max-width:340px; line-height:1.45;">
              💡 ${decoupling.status.advice}
            </div>
          </div>
        ` : '';

        this.dom.modalSplitsContent.innerHTML = `
          ${weatherPanelHtml}
          <!-- 4 大分段極值與配速策略指標 (Task T-11) -->
          <div class="splits-kpi-grid">
            <div class="splits-kpi-item">
              <span class="splits-kpi-label">⚡ 最速分段 (${isTimeRun ? 'Best Interval' : 'Best Lap'})</span>
              <span class="splits-kpi-val" style="color:var(--accent-cyan);">${fastest.pace} <small style="font-size:0.75rem;color:var(--text-muted)">/km</small></span>
              <span class="splits-kpi-sub">第 ${fastest.lap}組 (${fastestName}) | ${fastest.paceZone.label}</span>
            </div>
            <div class="splits-kpi-item">
              <span class="splits-kpi-label">🐢 最慢分段 (${isTimeRun ? 'Slowest Interval' : 'Slowest Lap'})</span>
              <span class="splits-kpi-val" style="color:var(--accent-orange);">${slowest.pace} <small style="font-size:0.75rem;color:var(--text-muted)">/km</small></span>
              <span class="splits-kpi-sub">第 ${slowest.lap}組 (${slowestName}) | ${slowest.paceZone.label}</span>
            </div>
            <div class="splits-kpi-item">
              <span class="splits-kpi-label">❤️ 分段心率表現</span>
              <span class="splits-kpi-val" style="color:var(--accent-lime);">${avgHr} <small style="font-size:0.75rem;color:var(--text-muted)">bpm (均)</small></span>
              <span class="splits-kpi-sub">最高心率: ${maxHr} bpm ${maxHr >= this.runnerProfile.lthr ? '🔥' : ''}</span>
            </div>
            <div class="splits-kpi-item">
              <span class="splits-kpi-label">🎯 配速控管策略</span>
              <span class="splits-kpi-val" style="font-size:1.05rem; color:var(--text-primary);">${strategyTitle}</span>
              <span class="splits-kpi-sub">${strategyDesc}</span>
            </div>
          </div>

          ${decouplingHtml}

          <!-- 每公里分段配速與心率雙軸折線圖畫布 (Task T-11 Chart.js) -->
          <div class="splits-chart-container">
            <canvas id="modalSplitsCanvas"></canvas>
          </div>

          <!-- 視圖切換列 -->
          <div class="splits-view-toggle">
            <div>
              <span style="font-weight:700; color:var(--text-primary); font-size:0.9rem;">每公里分段明細</span>
              <span class="text-muted" style="font-size:0.78rem; margin-left:0.5rem;">(共記錄 ${splits.length} 個分段)</span>
            </div>
            <div class="pill-group">
              <button class="pill-btn active" id="btnSplitsCardsView">卡片視圖</button>
              <button class="pill-btn" id="btnSplitsTableView">表格明細</button>
            </div>
          </div>

          <!-- 分段卡片容器 -->
          <div class="splits-grid" id="modalSplitsCardsWrap">${splitsHtml}</div>

          <!-- 分段詳細表格容器 (預設隱藏) -->
          <div class="splits-table-wrapper" id="modalSplitsTableWrap" style="display:none;">
            <table class="splits-table">
              <thead>
                <tr>
                  <th>分段</th>
                  <th>公里配速</th>
                  <th>累計時間</th>
                  <th>平均心率</th>
                  <th>配速強度</th>
                  <th>配速差 (Delta)</th>
                </tr>
              </thead>
              <tbody>
                ${tableRowsHtml}
              </tbody>
            </table>
          </div>
        `;

        // 繪製 Chart.js 每公里分段折線圖 (Task T-11)
        this.renderModalSplitsChart(splits);

        // 綁定卡片/表格切換事件
        const btnCards = document.getElementById('btnSplitsCardsView');
        const btnTable = document.getElementById('btnSplitsTableView');
        const wrapCards = document.getElementById('modalSplitsCardsWrap');
        const wrapTable = document.getElementById('modalSplitsTableWrap');

        if (btnCards && btnTable && wrapCards && wrapTable) {
          btnCards.addEventListener('click', () => {
            btnCards.classList.add('active');
            btnTable.classList.remove('active');
            wrapCards.style.display = 'grid';
            wrapTable.style.display = 'none';
          });
          btnTable.addEventListener('click', () => {
            btnTable.classList.add('active');
            btnCards.classList.remove('active');
            wrapCards.style.display = 'none';
            wrapTable.style.display = 'block';
          });
        }
      }

      // 初始化彈窗內天氣與體感等效配速修正面板 (Task T-WX-04)
      this._initModalWeatherPanel(act);
    }

    if (this.dom.lapSplitsModal) {
      this.dom.lapSplitsModal.classList.add('open');
    }
  }

  /**
   * 初始化單筆活動彈窗內的天氣／體感等效配速修正面板 (Task T-WX-04)
   */
  async _initModalWeatherPanel(act) {
    const panel = document.getElementById('modalWeatherPanel');
    if (!panel) return;

    const paceSec = act.paceAvgSec || parsePace(act.paceAvg);
    const wx = await weatherService.getWeatherForActivity(act.activityDate || act.activityDateRaw, act.activityId);

    // 若離線或查無資料，預設提供台灣常見氣溫讓使用者仍可手動微調
    let currentTemp = wx ? wx.tempC : 26.0;
    let currentHumidity = wx ? wx.humidityPct : 75;
    let currentSource = wx ? wx.source : 'fallback';
    const locName = wx ? wx.locationName : weatherService.getLocationSetting().name;

    const renderPanel = () => {
      const adj = calcWeatherAdjustment(paceSec, currentTemp, currentHumidity, {
        distanceKm: act.distanceKm,
        durationSec: act.durationTotalSec
      });
      const sourceBadge = currentSource === 'manual'
        ? '<span class="badge" style="background:rgba(163,230,53,0.15);color:var(--accent-lime);border:1px solid rgba(163,230,53,0.3);font-size:0.7rem;">✏️ 手動覆寫</span>'
        : currentSource === 'auto'
          ? `<span class="badge" style="background:rgba(0,242,254,0.12);color:var(--accent-cyan);border:1px solid rgba(0,242,254,0.28);font-size:0.7rem;">📡 Open-Meteo (${locName})</span>`
          : '<span class="badge" style="background:rgba(148,163,184,0.15);color:var(--text-muted);font-size:0.7rem;">⚙️ 離線預設值</span>';

      panel.innerHTML = `
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.5rem; margin-bottom:0.85rem;">
          <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
            <strong style="font-size:0.92rem; color:var(--text-primary);">${adj.stress.icon} 天氣與等效涼爽配速分析</strong>
            ${sourceBadge}
            <span class="badge" style="background:${adj.stress.color}22; color:${adj.stress.color}; border:1px solid ${adj.stress.color}55; font-size:0.72rem;">
              ${adj.stress.label} (露點 ${adj.dewPointC}°C)
            </span>
          </div>
          <div style="display:flex; gap:0.4rem; align-items:center;">
            <button type="button" class="btn btn-primary btn-sm" id="btnSaveWxOverride" style="padding:0.25rem 0.6rem; font-size:0.75rem;">💾 儲存修正</button>
            ${currentSource === 'manual' ? `<button type="button" class="btn btn-ghost btn-sm" id="btnResetWxOverride" style="padding:0.25rem 0.6rem; font-size:0.75rem;">↺ 還原自動</button>` : ''}
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap:0.75rem; margin-bottom:0.85rem;">
          <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px; padding:0.65rem 0.8rem;">
            <div style="font-size:0.72rem; color:var(--text-muted);">實跑均速</div>
            <div style="font-size:1.15rem; font-weight:700; font-family:var(--font-mono); color:var(--text-primary);">${act.paceAvg || formatPace(paceSec)}</div>
          </div>
          <div style="background:var(--bg-card); border:1px solid rgba(0,242,254,0.3); border-radius:8px; padding:0.65rem 0.8rem;">
            <div style="font-size:0.72rem; color:var(--text-muted);">等效涼爽配速 (15°C)</div>
            <div style="font-size:1.15rem; font-weight:800; font-family:var(--font-mono); color:var(--accent-cyan);">
              ${adj.coolPaceStr}
              ${adj.savedSecPerKm > 0 ? `<small style="font-size:0.72rem; color:var(--accent-lime); font-weight:600;">(-${adj.savedSecPerKm}s)</small>` : ''}
            </div>
          </div>
          <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px; padding:0.65rem 0.8rem;">
            <div style="font-size:0.72rem; color:var(--text-muted);">熱壓力掉速影響</div>
            <div style="font-size:1.15rem; font-weight:700; font-family:var(--font-mono); color:${adj.penaltyPct > 0 ? 'var(--accent-orange)' : 'var(--accent-lime)'};">
              ${adj.penaltyPct > 0 ? `+${adj.penaltyPct}% 慢` : '0.0% (無損)'}
            </div>
          </div>
          ${adj.adjustedVDOT ? `
          <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px; padding:0.65rem 0.8rem;">
            <div style="font-size:0.72rem; color:var(--text-muted);">熱修正等效 VDOT</div>
            <div style="font-size:1.15rem; font-weight:800; font-family:var(--font-mono); color:var(--accent-gold);">${adj.adjustedVDOT.toFixed(1)}</div>
          </div>` : ''}
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap:0.85rem; align-items:center;">
          <div>
            <div style="display:flex; justify-content:space-between; font-size:0.78rem; margin-bottom:0.25rem;">
              <label for="wxModalTempRange" style="color:var(--text-secondary);">🌡️ 氣溫 (°C)</label>
              <strong id="wxModalTempVal" style="color:var(--accent-orange); font-family:var(--font-mono);">${currentTemp.toFixed(1)} °C</strong>
            </div>
            <input type="range" id="wxModalTempRange" min="5" max="40" step="0.5" value="${currentTemp}" style="width:100%; accent-color:var(--accent-orange); cursor:pointer;">
          </div>
          <div>
            <div style="display:flex; justify-content:space-between; font-size:0.78rem; margin-bottom:0.25rem;">
              <label for="wxModalHumRange" style="color:var(--text-secondary);">💧 相對濕度 (%)</label>
              <strong id="wxModalHumVal" style="color:var(--accent-cyan); font-family:var(--font-mono);">${currentHumidity} %</strong>
            </div>
            <input type="range" id="wxModalHumRange" min="25" max="100" step="1" value="${currentHumidity}" style="width:100%; accent-color:var(--accent-cyan); cursor:pointer;">
          </div>
        </div>
        <div style="font-size:0.76rem; color:var(--text-muted); margin-top:0.55rem;">💡 ${adj.stress.advice}</div>
      `;

      const tempInput = document.getElementById('wxModalTempRange');
      const humInput = document.getElementById('wxModalHumRange');
      const btnSave = document.getElementById('btnSaveWxOverride');
      const btnReset = document.getElementById('btnResetWxOverride');

      if (tempInput) {
        tempInput.addEventListener('input', (e) => {
          currentTemp = parseFloat(e.target.value);
          currentSource = 'manual';
          renderPanel();
        });
      }
      if (humInput) {
        humInput.addEventListener('input', (e) => {
          currentHumidity = parseInt(e.target.value, 10);
          currentSource = 'manual';
          renderPanel();
        });
      }
      if (btnSave) {
        btnSave.addEventListener('click', () => {
          weatherService.saveOverride(act.activityId, currentTemp, currentHumidity);
          currentSource = 'manual';
          this.showToast(`已儲存 #${act.activityId} 天氣修正 (${currentTemp}°C / ${currentHumidity}%)`, 'success');
          if (this.currentView === 'training-logs') {
            this.renderTrainingLogsView();
          }
          renderPanel();
        });
      }
      if (btnReset) {
        btnReset.addEventListener('click', async () => {
          weatherService.clearOverride(act.activityId);
          const fresh = await weatherService.getWeatherForActivity(act.activityDate || act.activityDateRaw, act.activityId);
          currentTemp = fresh ? fresh.tempC : 26.0;
          currentHumidity = fresh ? fresh.humidityPct : 75;
          currentSource = fresh ? fresh.source : 'fallback';
          this.showToast('已還原為 Open-Meteo 自動抓取天氣', 'info');
          if (this.currentView === 'training-logs') {
            this.renderTrainingLogsView();
          }
          renderPanel();
        });
      }
    };

    renderPanel();
  }

  /**
   * 載入並同步資料 (強制最新到最舊倒序排列)
   */
  async loadApplicationData(forceRefresh = false) {
    this.renderLoadingState(true);
    this.updateStatusBadge(DataSourceStatus.LOADING);

    try {
      const result = await sheetsService.batchFetchAllTabs(forceRefresh);
      
      // 確保陣列由最新到最舊嚴格倒序排列 (Newest First)，並重新校驗分類
      if (result.logs && Array.isArray(result.logs)) {
        result.logs.forEach(l => {
          l.workoutType = classifyWorkoutType(l.activityName);
        });
        result.logs.sort((a, b) => getActivityTimestamp(b) - getActivityTimestamp(a));
      }

      this.data = result;
      // 自動從「訓練區間」頁籤 A1 欄位同步最新 VDOT 跑力基準與心率閥值
      if (result.zonesMeta && result.zonesMeta.vdot) {
        this.runnerProfile = {
          ...this.runnerProfile,
          vdot: Number(result.zonesMeta.vdot),
          lthr: Number(result.zonesMeta.lthr || this.runnerProfile.lthr),
          maxHr: Number(result.zonesMeta.maxHr || this.runnerProfile.maxHr)
        };
        storageService.saveRunnerProfile(this.runnerProfile);
        this.updateAthleteSidebar();
      }
      this.updateStatusBadge(result.status, result.lastSync);
      this.renderCurrentView();

      if (result.status === DataSourceStatus.MOCK) {
        this.showAlert(
          '目前處於 <strong>Mock Data 模擬展示模式</strong>（已載入高擬真標準測試集）。',
          'warning'
        );
      } else if (result.status === DataSourceStatus.LIVE) {
        this.showAlert(
          `🎉 <strong>Google Sheets 雲端連線成功</strong>！訓練日誌共載入 <strong>${result.logs.length}</strong> 筆活動 (已依最新日期向前排列)。`,
          'success'
        );
      } else {
        this.clearAlert();
      }
    } catch (err) {
      console.error('[App] 資料載入失敗:', err);
      this.updateStatusBadge(DataSourceStatus.ERROR);
      this.showAlert(`載入錯誤: ${err.message}`, 'danger');
    } finally {
      this.renderLoadingState(false);
    }
  }

  /**
   * 切換視圖
   */
  switchView(viewName) {
    if (this.currentView === viewName) return;
    if (this.weeklyLogObserver) {
      this.weeklyLogObserver.disconnect();
      this.weeklyLogObserver = null;
    }
    this.currentView = viewName;

    this.dom.navButtons.forEach(btn => {
      if (btn.getAttribute('data-view') === viewName) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    if (this.dom.sidebar) {
      this.dom.sidebar.classList.remove('open');
    }
    if (this.dom.sidebarBackdrop) {
      this.dom.sidebarBackdrop.classList.remove('active');
    }

    const titles = {
      'dashboard': '系統儀表板',
      'training-logs': '訓練日誌清單',
      'vdot-analysis': 'VDOT 跑力趨勢分析',
      'hr-zones': '心率區間對照與分析',
      'weekly-log': '週跑量日誌',
      'schedule': '課表執行與進度追蹤',
      'career': '生涯榮譽與時光機',
      'fitness': '體適能與狀態 (Fitness & Freshness)'
    };
    if (this.dom.pageTitle) {
      this.dom.pageTitle.textContent = titles[viewName] || '儀表板';
    }

    this.renderCurrentView();
  }

  renderCurrentView() {
    switch (this.currentView) {
      case 'dashboard':
        this.renderDashboard();
        break;
      case 'training-logs':
        this.renderTrainingLogsView();
        break;
      case 'vdot-analysis':
        this.renderVdotAnalysisView();
        break;
      case 'hr-zones':
        this.renderZonesView();
        break;
      case 'weekly-log':
        this.renderWeeklyLogView();
        break;
      case 'schedule':
        this.renderScheduleView();
        break;
      case 'career':
        this.renderCareerView();
        break;
      case 'fitness':
        this.renderFitnessView();
        break;
      default:
        this.renderDashboard();
    }
  }

  /**
   * 渲染儀表板首頁 (T-05 優化版：年度里程 + 倒序活動)
   */
  renderDashboard() {
    const logs = this.data.logs || [];

    // 強制最新分類與時間倒序排序 (由新到舊)
    logs.forEach(l => {
      l.workoutType = classifyWorkoutType(l.activityName);
    });
    logs.sort((a, b) => getActivityTimestamp(b) - getActivityTimestamp(a));

    // 需求 1：計算 2026 年度跑量 (YTD) 與 2025 去年全年跑量 (移除歷年累計)
    const currentYear = 2026;
    const lastYear = 2025;
    const logs2026 = logs.filter(l => (l.activityYear || getActivityYear(l.activityDate)) === currentYear);
    const logs2025 = logs.filter(l => (l.activityYear || getActivityYear(l.activityDate)) === lastYear);
    const year2026Km = logs2026.reduce((acc, cur) => acc + (cur.distanceKm || 0), 0);
    const year2025Km = logs2025.reduce((acc, cur) => acc + (cur.distanceKm || 0), 0);

    const avgCadence = logs.length > 0 
      ? Math.round(logs.reduce((acc, cur) => acc + (cur.cadenceAvg || 0), 0) / logs.length) 
      : 188;
    const avgHR = logs.length > 0 
      ? Math.round(logs.reduce((acc, cur) => acc + (cur.hrAvg || 0), 0) / logs.length) 
      : 145;

    // 智慧動態偵測：從 Google Sheets「課表」自動萃取即將到來的關鍵測驗/賽事里程碑
    const milestone = detectTargetMilestone(this.data.schedule || [], logs);

    // 計算 Task T-10: 週跑量聚合與 7 大訓練強度分佈
    const weeklyData = aggregateWeeklyVolume(logs, this.weeklyRange);
    const workoutTypeStats = calculateWorkoutTypeBreakdown(logs, 2026);

    // 計算 Task T-EXT-03: 五大心率/配速區間基準卡 (Zone Benchmark Cards)
    const benchmarkCards = computeZoneBenchmarkCards(this.runnerProfile, this.data.zones, this.data.zonesMeta);

    const html = `
      <!-- Hero 決戰測驗倒數模組 (完全動態連動 Google Sheets 課表) -->
      <section class="hero-countdown-card">
        <div class="countdown-flex">
          <div class="countdown-info">
            <h2>
              <span>${milestone.targetName}</span>
            </h2>
            <p>
              基準成績：<strong>${this.data.zonesMeta?.baselineCriterion || APP_CONFIG.ATHLETE.zonesCriterion || '2026/10/24 5K測驗 (VDOT 39.0)'}</strong> &bull; 
              本週期目標：<strong style="color:var(--accent-cyan);">${milestone.notes}</strong>
            </p>
          </div>
          <div class="countdown-badge">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            <span>${milestone.countdownBadgeText}</span>
          </div>
        </div>
      </section>

      <!-- 4 大 KPI 統計指標卡 (年度里程高光) -->
      <section class="grid-stats">
        <div class="stat-card">
          <div class="stat-label">當前跑力基準 (VDOT)</div>
          <div class="stat-value" style="color: var(--accent-cyan);">${this.runnerProfile.vdot.toFixed(1)}</div>
          <div class="stat-sub">跑者: ${this.runnerProfile.name || 'Tobby'} (${this.data.zonesMeta?.a1Raw || '訓練區間 A1'})</div>
        </div>

        <!-- 需求 1 優化：2026 年度跑量 (換成去年 2025 全年跑量對比，移除歷年累計) -->
        <div class="stat-card orange">
          <div class="stat-label">2026 年度跑量 (YTD)</div>
          <div class="stat-value" style="color: var(--accent-orange);">${year2026Km.toFixed(1)} <span style="font-size:1.1rem;color:var(--text-muted)">km</span></div>
          <div class="stat-sub">今年已完成 ${logs2026.length} 趟 (去年 2025: ${year2025Km.toFixed(1)} km)</div>
        </div>

        <div class="stat-card lime">
          <div class="stat-label">心率警戒監控 (LTHR / Max)</div>
          <div class="stat-value" style="color: var(--accent-lime);">${this.runnerProfile.lthr} <span style="font-size:1.1rem;color:var(--text-muted)">bpm</span></div>
          <div class="stat-sub">臨界 LTHR (佔 Max ${Math.round((this.runnerProfile.lthr / this.runnerProfile.maxHr) * 1000) / 10}%) | Max: ${this.runnerProfile.maxHr} bpm</div>
        </div>

        <div class="stat-card purple">
          <div class="stat-label">平均巡航步頻</div>
          <div class="stat-value" style="color: var(--accent-purple);">${avgCadence} <span style="font-size:1.1rem;color:var(--text-muted)">spm</span></div>
          <div class="stat-sub">全程平均心率約 ${avgHR} bpm</div>
        </div>
      </section>

      <!-- 隱形教練洞察：ACWR 疲勞紅綠燈 (急慢性訓練負荷比) -->
      ${(() => {
        const acwr = calculateACWR(logs);
        const maxBar = Math.max(1, ...acwr.weeklyLoads.map(w => w.load));
        return `
          <section class="card" style="margin-bottom: 1.5rem; border-left: 4px solid ${acwr.status.color};">
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:1rem;">
              <div style="display:flex; align-items:center; gap:1rem; flex-wrap:wrap;">
                <div style="min-width:110px;">
                  <div style="font-size:0.75rem; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.04em;">🩺 ACWR 負荷比</div>
                  <div style="font-size:2rem; font-weight:800; font-family:var(--font-mono); color:${acwr.status.color}; line-height:1.1;">
                    ${acwr.ratio.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.3rem;">
                    <span class="badge" style="background:${acwr.status.color}22; color:${acwr.status.color}; border:1px solid ${acwr.status.color}55; font-size:0.78rem; padding:0.22rem 0.65rem;">
                      ${acwr.status.icon} ${acwr.status.label}
                    </span>
                    <span style="font-size:0.78rem; color:var(--text-muted); font-family:var(--font-mono);">
                      急性(7天): <strong style="color:var(--text-primary);">${acwr.acuteLoad}</strong> &bull; 慢性(28天週均): <strong style="color:var(--text-primary);">${acwr.chronicLoad}</strong>
                      ${acwr.isStaleFallback ? ` &bull; 基準日 ${acwr.anchorDateStr}` : ''}
                    </span>
                  </div>
                  <div style="font-size:0.83rem; color:var(--text-secondary); line-height:1.5;">
                    💡 ${acwr.status.advice}
                  </div>
                  <div style="font-size:0.74rem; color:var(--text-muted); margin-top:0.3rem;">
                    📐 公式：<code>ACWR = 近 7 天總負荷 ÷ 近 28 天每週平均負荷</code>（最佳區間 0.80～1.30，&gt; 1.50 過勞警戒）
                  </div>
                </div>
              </div>

              <div style="display:flex; align-items:flex-end; gap:0.55rem; height:54px; padding:0.35rem 0.75rem; background:rgba(15,23,42,0.5); border:1px solid var(--border-color); border-radius:10px;" title="近 4 週訓練負荷 (TRIMP/點數)">
                ${acwr.weeklyLoads.map((w, idx) => {
                  const hPct = Math.max(12, Math.round((w.load / maxBar) * 100));
                  const barColor = idx === 3 ? acwr.status.color : 'rgba(148,163,184,0.45)';
                  return `
                    <div style="display:flex; flex-direction:column; align-items:center; gap:0.15rem; min-width:34px;">
                      <div style="width:16px; height:32px; display:flex; align-items:flex-end;">
                        <div style="width:100%; height:${hPct}%; background:${barColor}; border-radius:3px 3px 0 0;"></div>
                      </div>
                      <span style="font-size:0.62rem; color:var(--text-muted);">${w.label}</span>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          </section>
        `;
      })()}

      <!-- Task T-EXT-03: 首頁五大心率/配速區間速查基準卡 (Zone Benchmark Cards) -->
      <section class="benchmark-bar-section">
        <div class="benchmark-bar-header">
          <div class="benchmark-header-left">
            <span class="benchmark-pulse-dot" title="生理模型即時運算中"></span>
            <h3 class="benchmark-title">
              <span>VDOT</span>
              <span class="benchmark-vdot-pill">${this.runnerProfile.vdot.toFixed(1)}</span>
              <span>訓練配速與心率區間速查尺</span>
            </h3>
            <span class="benchmark-subtitle">(生理學 %LTHR 臨界心率模型)</span>
          </div>
          <div class="benchmark-header-right">
            <span class="benchmark-meta-item">
              臨界心率 LTHR: <strong style="color:var(--accent-orange);">${this.runnerProfile.lthr}</strong> bpm
              <small style="color:var(--text-muted);font-size:0.75rem;">(${Math.round((this.runnerProfile.lthr / this.runnerProfile.maxHr) * 1000) / 10}% Max)</small>
            </span>
            <span>&bull;</span>
            <span class="benchmark-meta-item">
              最大心率 Max: <strong style="color:var(--accent-danger);">${this.runnerProfile.maxHr}</strong> bpm
            </span>
            <button class="btn btn-outline btn-sm" id="btnBenchmarkSettings" title="自訂生理設定 (LTHR / MaxHR / VDOT)" style="padding: 0.25rem 0.65rem; font-size: 0.75rem;">
              ⚙️ 生理設定
            </button>
            <button class="btn btn-ghost btn-sm" id="btnBenchmarkGoZones" title="查看完整心率區間對照表" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; color: var(--accent-cyan);">
              深入分析 &rarr;
            </button>
          </div>
        </div>

        <div class="benchmark-cards-grid">
          ${benchmarkCards.map(item => `
            <div class="benchmark-zone-card ${item.isFeatured ? 'featured' : ''}" 
                 style="--zone-color: ${item.color};" 
                 data-zone-filter="${item.filterType}"
                 title="點擊前往日誌篩選「${item.title}」相關活動">
              <div class="benchmark-zone-top">
                <span class="benchmark-zone-name">${item.title}</span>
                <span class="benchmark-zone-pct">${item.pctLTHR}</span>
              </div>
              <div class="benchmark-zone-hr">${item.hrDisplay} <small>bpm</small></div>
              <div class="benchmark-zone-pace">${item.paceDisplay}</div>
              <div class="benchmark-zone-purpose">${item.purpose}</div>
            </div>
          `).join('')}
        </div>
      </section>

      <!-- Task T-10: 週訓練量推移與 7 大訓練強度分類分佈 (Weekly Mileage & Volume) -->
      <section class="card weekly-volume-section">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>
              週訓練量推移與強度分佈 (Task T-10)
            </h2>
            <small class="text-muted">自然週 (週一至週日) 連續時間軸聚合，支援 7 大強度堆疊柱狀圖與時數趨勢</small>
          </div>
          <div class="weekly-header-controls">
            <div class="pill-group" id="weeklyRangePillGroup">
              <button class="pill-btn ${this.weeklyRange === '8weeks' ? 'active' : ''}" data-range="8weeks">近 8 週</button>
              <button class="pill-btn ${this.weeklyRange === '12weeks' ? 'active' : ''}" data-range="12weeks">近 12 週</button>
              <button class="pill-btn ${this.weeklyRange === '2026' ? 'active' : ''}" data-range="2026">2026 全年</button>
              <button class="pill-btn ${this.weeklyRange === 'all' ? 'active' : ''}" data-range="all">全歷史</button>
            </div>
          </div>
        </div>

        <!-- 3 個動態體感指標 -->
        <div class="weekly-kpi-row">
          <div class="weekly-kpi-card">
            <span class="kpi-label">選定期間總跑量</span>
            <span class="kpi-value" style="color:var(--accent-cyan);">${weeklyData.summary.totalDistance} <small style="font-size:0.9rem;color:var(--text-muted)">km</small></span>
            <span class="kpi-sub">統計範圍涵蓋 ${weeklyData.summary.weeksCount} 週 | 總耗時 ${weeklyData.summary.totalHours} 小時</span>
          </div>
          <div class="weekly-kpi-card">
            <span class="kpi-label">平均週跑量</span>
            <span class="kpi-value" style="color:var(--accent-lime);">${weeklyData.summary.avgWeeklyDistance} <small style="font-size:0.9rem;color:var(--text-muted)">km/週</small></span>
            <span class="kpi-sub">單週最高巔峰: ${weeklyData.summary.maxWeeklyDistance} km</span>
          </div>
          <div class="weekly-kpi-card">
            <span class="kpi-label">80/20 訓練黃金法則</span>
            <div style="display:flex;align-items:center;gap:0.5rem;margin-top:0.2rem;">
              <span class="badge-rule-8020">
                有氧底子 ${weeklyData.summary.aerobicPercent}% : 質量課 ${weeklyData.summary.qualityPercent}%
              </span>
            </div>
            <span class="kpi-sub">有氧 ${weeklyData.summary.aerobicKm} km | 質量 ${weeklyData.summary.qualityKm} km (T+I+R+賽事)</span>
          </div>
        </div>

        <!-- 週跑量 Chart.js 畫布 -->
        <div class="weekly-chart-canvas-container">
          <canvas id="dashWeeklyVolumeCanvas"></canvas>
        </div>

        <!-- 2026 年度 7 大訓練強度全局卡片網格 -->
        <div class="workout-types-summary-container">
          <div class="workout-types-title-row">
            <div>
              <strong style="color:var(--text-primary); font-size:0.95rem;">2026 年度 7 大訓練強度分佈</strong>
              <span style="font-size:0.75rem; color:var(--text-muted); margin-left:0.5rem;">(點擊卡片可前往日誌直接篩選)</span>
            </div>
            <span class="badge badge-easy">2026 全年累計 ${workoutTypeStats.totalDistance} km (${workoutTypeStats.totalHours}h)</span>
          </div>
          <div class="workout-types-grid">
            ${workoutTypeStats.breakdown.map(item => `
              <div class="type-summary-card" style="--type-color: ${item.color}" data-workout-type="${item.key}" title="${item.desc}">
                <div class="type-card-top">
                  <span class="badge ${item.badgeClass}">${item.label}</span>
                  <span style="font-size:0.75rem; font-weight:700; color:${item.color}">${item.percent}%</span>
                </div>
                <div class="type-card-stats">
                  <span class="type-card-km">${item.km} <small style="font-size:0.75rem;color:var(--text-muted)">km</small></span>
                  <span class="type-card-meta">${item.count} 趟 | 均速 ${item.avgPaceStr}</span>
                </div>
                <div class="type-card-bar-track">
                  <div class="type-card-bar-fill" style="width: ${item.percent}%;"></div>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </section>

      <!-- Strava 風格：本月 vs 上月累積跑量對比 (桃紅線 vs 深灰線) -->
      ${(() => {
        const comp = calculateMonthlyCumulativeComparison(logs, new Date());
        const isAhead = comp.deltaSameDayKm >= 0;
        const deltaSign = isAhead ? '+' : '';
        return `
          <section class="card" style="margin-bottom: 1.5rem;">
            <div class="card-header">
              <div>
                <h2 class="card-title">📈 本月 vs 上月累積跑量對比 (${comp.currMonthLabel} vs ${comp.prevMonthLabel})</h2>
                <small class="text-muted">桃紅線為本月截至今日（${comp.todayDay}日）累積進度，深灰線為上個月全月累積基準</small>
              </div>
              <div style="display:flex; gap:1rem; align-items:center; flex-wrap:wrap;">
                <div style="text-align:right;">
                  <div style="font-size:0.72rem; color:var(--text-muted);">本月累積 (${comp.todayDay}日止)</div>
                  <div style="font-size:1.15rem; font-weight:800; font-family:var(--font-mono); color:#ec4899;">${comp.currToDateKm} km</div>
                </div>
                <div style="text-align:right;">
                  <div style="font-size:0.72rem; color:var(--text-muted);">較上月同期 (${comp.prevSameDayKm} km)</div>
                  <div style="font-size:1.05rem; font-weight:700; font-family:var(--font-mono); color:${isAhead ? 'var(--accent-lime)' : 'var(--accent-orange)'};">
                    ${deltaSign}${comp.deltaSameDayKm} km ${isAhead ? '▲ 領先' : '▼ 落後'}
                  </div>
                </div>
                <div style="text-align:right;">
                  <div style="font-size:0.72rem; color:var(--text-muted);">上月全月總計</div>
                  <div style="font-size:1.05rem; font-weight:700; font-family:var(--font-mono); color:#94a3b8;">${comp.prevFullMonthKm} km</div>
                </div>
              </div>
            </div>
            <div class="chart-container-box" style="height: 240px;">
              <canvas id="dashMonthlyCompCanvas"></canvas>
            </div>
          </section>
        `;
      })()}

      <!-- 心率強度區間分佈 (2026 年度) -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><path d="M12 2a10 10 0 0 1 10 10h-10z"></path></svg>
              心率強度區間分佈 (2026 年度)
            </h3>
            <small class="text-muted">今年度已記錄 ${logs2026.length} 趟訓練之強度比例</small>
          </div>
          <button class="btn btn-ghost btn-sm" id="btnGoZones">深度分析 &rarr;</button>
        </div>
        <div class="chart-container-dash" style="padding: 0.4rem 0;">
          <div class="zone-dash-layout">
            <div style="position: relative; width: 130px; height: 130px; margin: 0 auto;">
              <canvas id="dashHrCanvas"></canvas>
            </div>
            <div class="zone-legend-list" id="dashHrLegend">
              <!-- 動態注入各區間佔比 -->
            </div>
          </div>
        </div>
      </section>
    `;

    this.dom.pageContent.innerHTML = html;

    // 繪製本月 vs 上月累積跑量對比圖
    const monthlyComp = calculateMonthlyCumulativeComparison(logs, new Date());
    this.renderDashMonthlyCompChart(monthlyComp);

    // 繪製 Task T-10: 週訓練量推移堆疊柱狀圖與時數線
    this.renderDashWeeklyChart(weeklyData);

    // 繪製首頁 心率強度區間環形圖 (鎖定 2026 當年度累計，連動跑者即時生理設定)
    const hrStats2026 = calculateHeartRateDistribution(logs2026.length > 0 ? logs2026 : logs, this.runnerProfile);
    this.renderDashHrChart(hrStats2026);

    // 綁定週量期間切換按鈕 (Task T-10)
    document.querySelectorAll('#weeklyRangePillGroup .pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const newRange = e.currentTarget.getAttribute('data-range');
        if (newRange && newRange !== this.weeklyRange) {
          this.weeklyRange = newRange;
          this.renderDashboard();
        }
      });
    });

    // 綁定 7 大訓練強度卡片點擊過濾 (Task T-10 -> T-06)
    document.querySelectorAll('.type-summary-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const type = e.currentTarget.getAttribute('data-workout-type');
        if (type) {
          this.activeLogFilter = type;
          this.switchView('training-logs');
        }
      });
    });

    document.getElementById('btnGoLogs')?.addEventListener('click', () => this.switchView('training-logs'));
    document.getElementById('btnGoVdot')?.addEventListener('click', () => this.switchView('vdot-analysis'));
    document.getElementById('btnGoZones')?.addEventListener('click', () => this.switchView('hr-zones'));

    // 綁定五大區間基準卡點擊跳轉日誌 (Task T-EXT-03)
    document.querySelectorAll('.benchmark-zone-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const filterType = e.currentTarget.getAttribute('data-zone-filter');
        if (filterType) {
          this.activeLogFilter = filterType;
          this.logsCurrentPage = 1;
          this.switchView('training-logs');
        }
      });
    });

    document.getElementById('btnBenchmarkGoZones')?.addEventListener('click', () => {
      this.switchView('hr-zones');
    });

    document.getElementById('btnBenchmarkSettings')?.addEventListener('click', () => {
      this.dom.btnOpenSettingsHeader?.click();
    });

    document.querySelectorAll('.btn-view-splits').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        this.openLapSplitsModal(id);
      });
    });
  }

  /**
   * 渲染訓練日誌清單頁 (Task T-EXT-02: 補全 RPE/TRIMP/步幅/爬升 + 純前端高效能分頁)
   */
  renderTrainingLogsView() {
    const logs = this.data.logs || [];

    // 強制最新分類與時間倒序排序 (由新到舊)
    logs.forEach(l => {
      l.workoutType = classifyWorkoutType(l.activityName);
    });
    logs.sort((a, b) => getActivityTimestamp(b) - getActivityTimestamp(a));

    const filterType = this.activeLogFilter;
    const query = this.searchQuery.toLowerCase().trim();

    // 依類別與搜尋字串過濾
    const filteredLogs = logs.filter(log => {
      const matchType = filterType === 'ALL' || log.workoutType === filterType;
      const matchQuery = !query || 
        log.activityName.toLowerCase().includes(query) ||
        (log.notes && log.notes.toLowerCase().includes(query)) ||
        formatDate(log.activityDate).includes(query);
      return matchType && matchQuery;
    });

    // 分頁計算 (Task T-EXT-02)
    const totalCount = filteredLogs.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / this.logsPageSize));
    if (this.logsCurrentPage > totalPages) this.logsCurrentPage = totalPages;
    if (this.logsCurrentPage < 1) this.logsCurrentPage = 1;

    const startIdx = (this.logsCurrentPage - 1) * this.logsPageSize;
    const endIdx = Math.min(startIdx + this.logsPageSize, totalCount);
    const paginatedLogs = filteredLogs.slice(startIdx, endIdx);

    // 統計各類別數量
    const counts = {
      ALL: logs.length,
      EASY: logs.filter(l => l.workoutType === 'EASY').length,
      MARATHON: logs.filter(l => l.workoutType === 'MARATHON').length,
      THRESHOLD: logs.filter(l => l.workoutType === 'THRESHOLD').length,
      INTERVAL: logs.filter(l => l.workoutType === 'INTERVAL').length,
      REPETITION: logs.filter(l => l.workoutType === 'REPETITION').length,
      RACE: logs.filter(l => l.workoutType === 'RACE').length,
      TEST: logs.filter(l => l.workoutType === 'TEST').length
    };

    this.dom.pageContent.innerHTML = `
      <section class="card card-logs-table">
        <div class="card-header">
          <div>
            <h2 class="card-title">Garmin 訓練日誌總表 (${filteredLogs.length} / ${logs.length} 筆)</h2>
            <small class="text-muted">已依最新日期倒序排列，支援 Jack Daniels 完整 7 大強度篩選、RPE/TRIMP 負荷分析與流暢分頁</small>
          </div>
          <div class="search-input-wrapper" style="max-width: 280px; width: 100%;">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
            <input type="text" id="logSearchInput" class="form-control" placeholder="搜尋日誌名稱、日期或備註..." value="${this.searchQuery}">
          </div>
        </div>

        <!-- 需求 3：擴充 Jack Daniels 7 大分類 Pills -->
        <div class="filter-pill-bar">
          <button class="filter-pill ${filterType === 'ALL' ? 'active' : ''}" data-type="ALL">全部 (${counts.ALL})</button>
          <button class="filter-pill ${filterType === 'EASY' ? 'active' : ''}" data-type="EASY">E 輕鬆跑 (${counts.EASY})</button>
          <button class="filter-pill ${filterType === 'MARATHON' ? 'active' : ''}" data-type="MARATHON">M 馬拉松 (${counts.MARATHON})</button>
          <button class="filter-pill ${filterType === 'THRESHOLD' ? 'active' : ''}" data-type="THRESHOLD">T 門檻跑 (${counts.THRESHOLD})</button>
          <button class="filter-pill ${filterType === 'INTERVAL' ? 'active' : ''}" data-type="INTERVAL">I 最大攝氧 (${counts.INTERVAL})</button>
          <button class="filter-pill ${filterType === 'REPETITION' ? 'active' : ''}" data-type="REPETITION">R 速度跑 (${counts.REPETITION})</button>
          <button class="filter-pill ${filterType === 'RACE' ? 'active' : ''}" data-type="RACE">比賽賽事 (${counts.RACE})</button>
          <button class="filter-pill ${filterType === 'TEST' ? 'active' : ''}" data-type="TEST">跑力測驗 (${counts.TEST})</button>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>日期 (新 ➔ 舊)</th>
                <th>活動名稱</th>
                <th>強度類型</th>
                <th>距離 (km)</th>
                <th>平均配速</th>
                <th>天氣 / 等效配速</th>
                <th>總時間</th>
                <th>平均心率</th>
                <th>步頻 / 步幅</th>
                <th>自覺強度 (RPE)</th>
                <th>負荷 (TRIMP)</th>
                <th>總爬升</th>
                <th>每公里分段</th>
              </tr>
            </thead>
            <tbody>
              ${paginatedLogs.length === 0 ? `
                <tr>
                  <td colspan="13" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
                    查無符合條件的訓練日誌紀錄
                  </td>
                </tr>
              ` : paginatedLogs.map(log => {
                const wType = log.workoutType || 'EASY';
                const badgeClass = this._getBadgeClass(wType);
                const splitsCount = log.lapSplits ? log.lapSplits.length : 0;
                const isHighHr = log.hrAvg && log.hrAvg >= this.runnerProfile.lthr;
                return `
                  <tr>
                    <td><code>${formatDate(log.activityDate)}</code></td>
                    <td>
                      <div style="display:flex; flex-direction:column;">
                        <strong>${log.activityName}</strong>
                        <small class="text-muted" style="font-size:0.7rem; font-family:var(--font-mono)">#${log.activityId}</small>
                      </div>
                    </td>
                    <td><span class="badge ${badgeClass}">${this._getWorkoutLabel(wType)}</span></td>
                    <td style="color: var(--accent-cyan); font-weight: 700;">${log.distanceKm ? log.distanceKm.toFixed(2) : '-'}</td>
                    <td><code>${log.paceAvg}</code></td>
                    <td class="wx-log-cell" data-wx-id="${log.activityId}" style="cursor:pointer;" title="點擊開啟天氣與等效涼爽配速微調">
                      <span class="text-muted" style="font-size:0.75rem;">⏳ 載入中</span>
                    </td>
                    <td>${log.durationTotal}</td>
                    <td><span style="color: ${isHighHr ? 'var(--accent-danger)' : 'var(--text-primary)'}; font-weight:600;">${log.hrAvg ? log.hrAvg + ' bpm' : '-'}</span></td>
                    <td>
                      <span>${log.cadenceAvg ? log.cadenceAvg + ' spm' : '-'}</span>
                      ${log.strideLengthM ? `<br><small class="text-muted">${log.strideLengthM}m</small>` : ''}
                    </td>
                    <td>${this._getRpeBadge(log.rpe)}</td>
                    <td>${this._getLoadBadge(log.trainingLoad)}</td>
                    <td>${log.elevationGain ? log.elevationGain + ' m' : '0 m'}</td>
                    <td>
                      <button class="btn btn-outline btn-sm btn-view-splits" data-id="${log.activityId}">
                        ${splitsCount > 0 ? (log.lapSplits.some(s => s.isTimeBased) ? `⏱️ ${splitsCount}組 間歇` : `🔍 ${splitsCount}k 分段`) : '無分段'}
                      </button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <!-- 分頁控制導航條 (Task T-EXT-02) -->
        <div class="pagination-container">
          <div class="pagination-info">
            <span>顯示第 <strong>${totalCount > 0 ? startIdx + 1 : 0}</strong> ~ <strong>${endIdx}</strong> 筆 (本頁 <strong>${paginatedLogs.length}</strong> 筆 / 篩選 <strong>${totalCount}</strong> 筆 / 全庫 <strong>${logs.length}</strong> 筆)</span>
            <div class="pagination-size-selector">
              <span>每頁顯示:</span>
              <select id="logPageSizeSelect" class="page-size-select">
                <option value="15" ${this.logsPageSize === 15 ? 'selected' : ''}>15 筆</option>
                <option value="25" ${this.logsPageSize === 25 ? 'selected' : ''}>25 筆</option>
                <option value="50" ${this.logsPageSize === 50 ? 'selected' : ''}>50 筆</option>
                <option value="100" ${this.logsPageSize === 100 ? 'selected' : ''}>100 筆</option>
                <option value="9999" ${this.logsPageSize === 9999 ? 'selected' : ''}>全部顯示</option>
              </select>
            </div>
          </div>
          ${this._renderPaginationControls(this.logsCurrentPage, totalPages)}
        </div>
      </section>
    `;

    // 篩選標籤事件
    document.querySelectorAll('.filter-pill').forEach(btn => {
      btn.addEventListener('click', (e) => {
        this.activeLogFilter = e.currentTarget.getAttribute('data-type');
        this.logsCurrentPage = 1; // 重設回第 1 頁
        this.renderTrainingLogsView();
      });
    });

    // 搜尋輸入事件 (防抖並重設回第 1 頁)
    const searchInput = document.getElementById('logSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value;
        this.logsCurrentPage = 1; // 搜尋條件變更回第 1 頁
        this.renderTrainingLogsView();
        const inp = document.getElementById('logSearchInput');
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      });
    }

    // 分頁按鈕點擊事件
    document.querySelectorAll('.page-btn[data-page]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const targetPage = parseInt(e.currentTarget.getAttribute('data-page'), 10);
        if (!isNaN(targetPage) && targetPage >= 1 && targetPage <= totalPages && targetPage !== this.logsCurrentPage) {
          this.logsCurrentPage = targetPage;
          this.renderTrainingLogsView();
          const tableCard = document.querySelector('.card-logs-table');
          if (tableCard) {
            tableCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }
      });
    });

    // 每頁筆數切換事件
    const pageSizeSelect = document.getElementById('logPageSizeSelect');
    if (pageSizeSelect) {
      pageSizeSelect.addEventListener('change', (e) => {
        this.logsPageSize = parseInt(e.target.value, 10) || 15;
        this.logsCurrentPage = 1;
        this.renderTrainingLogsView();
      });
    }

    // 查看分段彈窗事件
    document.querySelectorAll('.btn-view-splits').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        this.openLapSplitsModal(id);
      });
    });

    // 點擊天氣欄位亦可開啟單筆天氣微調彈窗
    document.querySelectorAll('.wx-log-cell').forEach(cell => {
      cell.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-wx-id');
        if (id) this.openLapSplitsModal(id);
      });
    });

    // 非同步批次抓取本頁活動歷史天氣並更新表格 (Task T-WX-05)
    this._hydrateLogsWeather(paginatedLogs);
  }

  /**
   * 非同步填充訓練日誌表格的天氣與等效涼爽配速標籤
   */
  async _hydrateLogsWeather(logs = []) {
    if (!logs || logs.length === 0) return;
    const weatherMap = await weatherService.batchGetWeatherForActivities(logs, 3);

    logs.forEach(log => {
      const cell = document.querySelector(`.wx-log-cell[data-wx-id="${log.activityId}"]`);
      if (!cell) return;

      const wx = weatherMap.get(String(log.activityId));
      if (!wx) {
        cell.innerHTML = `<span class="text-muted" style="font-size:0.74rem;">點擊設定 ✏️</span>`;
        return;
      }

      const paceSec = log.paceAvgSec || parsePace(log.paceAvg);
      const adj = calcWeatherAdjustment(paceSec, wx.tempC, wx.humidityPct);
      const sourceMark = wx.source === 'manual' ? '✏️ ' : '';

      cell.innerHTML = `
        <div style="display:flex; flex-direction:column; line-height:1.3;">
          <span style="font-size:0.76rem; color:${adj.stress.color}; font-weight:600;">
            ${sourceMark}${adj.stress.icon} ${wx.tempC}°C · ${wx.humidityPct}%
          </span>
          <span style="font-size:0.74rem; font-family:var(--font-mono); color:${adj.penaltyPct > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)'};">
            ${adj.penaltyPct > 0 ? `等效 ${adj.coolPaceStr}` : '無熱損'}
          </span>
        </div>
      `;
    });
  }

  /**
   * 產出分頁控制器按鈕組件 HTML
   */
  _renderPaginationControls(currentPage, totalPages) {
    if (totalPages <= 1) return '';

    const pages = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (currentPage > 3) pages.push('...');
      const start = Math.max(2, currentPage - 1);
      const end = Math.min(totalPages - 1, currentPage + 1);
      for (let i = start; i <= end; i++) pages.push(i);
      if (currentPage < totalPages - 2) pages.push('...');
      pages.push(totalPages);
    }

    return `
      <div class="pagination-controls">
        <button class="page-btn" data-page="1" ${currentPage === 1 ? 'disabled' : ''} title="第一頁">&laquo;</button>
        <button class="page-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''} title="上一頁">&lsaquo;</button>
        ${pages.map(p => {
          if (p === '...') return `<span class="page-ellipsis">&hellip;</span>`;
          return `<button class="page-btn ${p === currentPage ? 'active' : ''}" data-page="${p}">${p}</button>`;
        }).join('')}
        <button class="page-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''} title="下一頁">&rsaquo;</button>
        <button class="page-btn" data-page="${totalPages}" ${currentPage === totalPages ? 'disabled' : ''} title="最後一頁">&raquo;</button>
      </div>
    `;
  }

  /**
   * 取得 RPE 自覺用力程度標籤 HTML (1~10)
   */
  _getRpeBadge(rpe) {
    if (rpe === null || rpe === undefined || isNaN(rpe)) {
      return '<span class="text-muted">-</span>';
    }
    const val = Number(rpe);
    let badgeClass = 'badge-rpe-low';
    if (val >= 8) {
      badgeClass = 'badge-rpe-high';
    } else if (val >= 5) {
      badgeClass = 'badge-rpe-med';
    }
    return `<span class="badge ${badgeClass}" title="自覺用力程度 (Borg 1~10): ${val}">RPE ${val}</span>`;
  }

  /**
   * 取得 TRIMP 訓練衝量負荷標籤 HTML
   */
  _getLoadBadge(load) {
    if (load === null || load === undefined || isNaN(load) || load <= 0) {
      return '<span class="text-muted">-</span>';
    }
    const val = Math.round(Number(load) * 10) / 10;
    return `<span class="badge badge-load" title="TRIMP 訓練點數 (心率負荷衝量)">${val}</span>`;
  }

  _getBadgeClass(wType) {
    switch (wType) {
      case 'EASY': return 'badge-easy';
      case 'MARATHON': return 'badge-marathon';
      case 'THRESHOLD': return 'badge-threshold';
      case 'INTERVAL': return 'badge-interval';
      case 'REPETITION': return 'badge-repetition';
      case 'RACE': return 'badge-race';
      case 'TEST': return 'badge-test';
      default: return 'badge-general';
    }
  }

  _getWorkoutLabel(wType) {
    switch (wType) {
      case 'EASY': return 'E 輕鬆跑';
      case 'MARATHON': return 'M 馬拉松';
      case 'THRESHOLD': return 'T 門檻跑';
      case 'INTERVAL': return 'I 攝氧間歇';
      case 'REPETITION': return 'R 速度跑';
      case 'RACE': return 'RACE 比賽';
      case 'TEST': return 'TEST 測驗';
      default: return wType;
    }
  }

  /**
   * 渲染訓練區間深度分析頁 (Task T-09: 支援 2026 年度累計與上個月 vs 這個月對比)
   */
  renderZonesView() {
    const zones = this.data.zones || [];
    const logs = this.data.logs || [];

    // 1. 2026 當年度整體數據
    const logs2026 = logs.filter(l => (l.activityYear || getActivityYear(l.activityDate)) === 2026);
    const hrStatsYear = calculateHeartRateDistribution(logs2026.length > 0 ? logs2026 : logs, this.runnerProfile);

    // 2. 萃取最新兩月份資料 (例如上個月 2026-09 與這個月 2026-10)
    const { currentMonth, previousMonth } = getLatestTwoMonths(logs);
    const logsCurr = filterActivitiesByPeriod(logs, currentMonth);
    const logsPrev = filterActivitiesByPeriod(logs, previousMonth);
    const hrStatsCurr = calculateHeartRateDistribution(logsCurr, this.runnerProfile);
    const hrStatsPrev = calculateHeartRateDistribution(logsPrev, this.runnerProfile);

    // 3. 計算 LTHR 佔最大心率之精準百分比與推導模型
    const lthrPctOfMax = Math.round((this.runnerProfile.lthr / this.runnerProfile.maxHr) * 1000) / 10;

    this.dom.pageContent.innerHTML = `
      <!-- 4 大心率指標卡 (2026 年度體能基底) -->
      <section class="grid-stats">
        <div class="stat-card">
          <div class="stat-label" style="display:flex;justify-content:space-between;align-items:center;">
            <span>生理心率雙基準 (LTHR / Max)</span>
            <span class="badge badge-threshold" style="font-size:0.72rem;padding:0.15rem 0.45rem;">${lthrPctOfMax}% Max HR</span>
          </div>
          <div class="stat-value" style="display:flex;align-items:baseline;gap:0.5rem;flex-wrap:wrap;">
            <span style="color: var(--accent-cyan); font-size:1.85rem;" title="乳酸門檻心率">${this.runnerProfile.lthr} <small style="font-size:0.9rem;color:var(--text-muted)">LTHR</small></span>
            <span style="color: var(--border-color); font-weight:300;">/</span>
            <span style="color: var(--accent-danger); font-size:1.6rem;" title="最大心率">${this.runnerProfile.maxHr} <small style="font-size:0.9rem;color:var(--text-muted)">Max HR</small></span>
          </div>
          <div class="stat-sub" style="margin-top:0.35rem;line-height:1.45;">
            <span>📐 <strong>LTHR 換算：</strong>Max HR (${this.runnerProfile.maxHr}) × ${lthrPctOfMax}% ≈ <strong>${this.runnerProfile.lthr} bpm</strong></span>
          </div>
        </div>

        <div class="stat-card lime">
          <div class="stat-label">2026 有氧基底 (Z1 + Z2)</div>
          <div class="stat-value" style="color: var(--accent-lime);">${hrStatsYear.aerobicBasePercent}%</div>
          <div class="stat-sub">${hrStatsYear.isPolarized ? '✅ 符合 80/20 金字塔黃金法則' : '需適度增加輕鬆有氧跑量'}</div>
        </div>

        <div class="stat-card orange">
          <div class="stat-label">高強度刺激 (Z4 + Z5)</div>
          <div class="stat-value" style="color: var(--accent-orange);">${hrStatsYear.highIntensityPercent}%</div>
          <div class="stat-sub">門檻與最大攝氧衝刺負荷</div>
        </div>

        <div class="stat-card purple">
          <div class="stat-label">2026 年度已分析跑量</div>
          <div class="stat-value" style="color: var(--accent-purple);">${hrStatsYear.totalAnalyzedKm} <small style="font-size:1.1rem;color:var(--text-muted)">km</small></div>
          <div class="stat-sub">涵蓋 2026 全年 ${logs2026.length} 次活動紀錄</div>
        </div>
      </section>

      <!-- ★ 需求亮點：上個月 vs 這個月 心率區間圓餅圖對比 ★ -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h3 class="card-title">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><path d="M12 2a10 10 0 0 1 10 10h-10z"></path></svg>
              月度心率強度對比：${previousMonth} (上個月) vs ${currentMonth} (這個月)
            </h3>
            <small class="text-muted">比較最近兩個月份的強度移轉，掌握備賽期基礎打底與衝刺調整成效</small>
          </div>
          <div class="month-compare-badge">
            <span>📅 月度週期追蹤</span>
          </div>
        </div>

        <div class="grid-charts-2col" style="margin-top: 1rem;">
          <!-- 上個月圓餅圖卡片 -->
          <div style="background: rgba(10, 14, 23, 0.45); border-radius: var(--radius-sm); padding: 1.25rem; border: 1px solid var(--border-color);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
              <h4 style="font-size: 0.95rem; font-weight: 700; color: var(--accent-cyan); display: flex; align-items: center; gap: 0.4rem;">
                <span>⏮️ 上個月 (${previousMonth})</span>
              </h4>
              <span class="badge badge-easy">共 ${hrStatsPrev.activityCount} 趟 / ${hrStatsPrev.totalAnalyzedKm} km</span>
            </div>
            <div style="height: 250px; position: relative;">
              <canvas id="zonesPrevMonthCanvas"></canvas>
            </div>
            <div style="margin-top: 0.75rem; text-align: center; font-size: 0.82rem; color: var(--text-secondary);">
              Z1+Z2 低強度有氧打底：<strong style="color: var(--accent-lime);">${hrStatsPrev.aerobicBasePercent}%</strong>
            </div>
          </div>

          <!-- 這個月圓餅圖卡片 -->
          <div style="background: rgba(10, 14, 23, 0.45); border-radius: var(--radius-sm); padding: 1.25rem; border: 1px solid var(--border-color);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
              <h4 style="font-size: 0.95rem; font-weight: 700; color: var(--accent-orange); display: flex; align-items: center; gap: 0.4rem;">
                <span>▶️ 這個月 (${currentMonth})</span>
              </h4>
              <span class="badge badge-threshold">共 ${hrStatsCurr.activityCount} 趟 / ${hrStatsCurr.totalAnalyzedKm} km</span>
            </div>
            <div style="height: 250px; position: relative;">
              <canvas id="zonesCurrMonthCanvas"></canvas>
            </div>
            <div style="margin-top: 0.75rem; text-align: center; font-size: 0.82rem; color: var(--text-secondary);">
              Z1+Z2 低強度有氧打底：<strong style="color: var(--accent-lime);">${hrStatsCurr.aerobicBasePercent}%</strong>
            </div>
          </div>
        </div>

        <!-- 訓練教練月度動態洞察 -->
        <div class="month-insight-box">
          💡 <strong>月度心率轉移洞察：</strong>
          <strong>${currentMonth} (本月)</strong> 目前已完成 <strong>${hrStatsCurr.activityCount}</strong> 趟訓練（累積 <strong>${hrStatsCurr.totalAnalyzedKm} km</strong>），
          低強度有氧（Zone 1 恢復 + Zone 2 輕鬆）佔比高達 <strong style="color:var(--accent-lime);">${hrStatsCurr.aerobicBasePercent}%</strong>；
          對照 <strong>${previousMonth} (上月)</strong> 累積 <strong>${hrStatsPrev.totalAnalyzedKm} km</strong>（有氧佔比 <strong style="color:var(--accent-lime);">${hrStatsPrev.aerobicBasePercent}%</strong>），
          本月心率負荷控制得宜，微血管與粒線體修復效果良好，為 <strong>10/24 VDOT 決戰測驗</strong> 奠定良好神經與體能儲備！
        </div>
      </section>

      <!-- 2026 全年累積跑量長條圖 -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h3 class="card-title">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>
              2026 年度各心率區間累積跑量分佈 (公里)
            </h3>
            <small class="text-muted">依 2026 年度 106 趟活動統計各強度區間所累積之總里程</small>
          </div>
          <span class="badge badge-threshold">2026 全年分佈</span>
        </div>
        <div class="chart-container-box">
          <canvas id="zonesBarCanvas"></canvas>
        </div>
      </section>

      <!-- 隱形教練洞察：長距離耐力穩定度趨勢（後半程心率漂移） -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h3 class="card-title">
              <span>💓 長距離耐力穩定度趨勢（後半程心率漂移）</span>
            </h3>
            <small class="text-muted">比較 6km 以上有氧跑「後半段 vs 前半段」的配速心率效率：≤ 5% 代表耐力穩固；負值代表後半程越跑越順（或前段暖身較慢）</small>
          </div>
          <span class="badge" style="background:rgba(16,185,129,0.12); color:#10b981; border:1px solid rgba(16,185,129,0.3);">目標警戒線 ≤ 5%</span>
        </div>
        <div class="chart-container-box" style="height: 260px;">
          <canvas id="zonesDecouplingCanvas"></canvas>
        </div>
      </section>

      <!-- 跑者心率與配速訓練區間對照標準表 -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">跑者心率與配速訓練區間對照表 (基準: VDOT ${this.runnerProfile.vdot.toFixed(1)} | LTHR: ${this.runnerProfile.lthr} bpm | Max HR: ${this.runnerProfile.maxHr} bpm)</h2>
            <small class="text-muted">整合試算表「訓練區間」與「實戰心率強度對照表」，包含建議配速、%LTHR、%Max HR、RPE 體感指標與實戰指令</small>
          </div>
          <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
            <span class="badge badge-test">VDOT ${this.runnerProfile.vdot.toFixed(1)} Standard</span>
            <span class="badge badge-threshold">LTHR ${this.runnerProfile.lthr} bpm</span>
            <span class="badge badge-interval">Max HR ${this.runnerProfile.maxHr} bpm</span>
          </div>
        </div>

        <!-- 生理基準與 LTHR 推導公式詳解方塊 -->
        <div class="lthr-formula-box" style="margin: 0.5rem 1.5rem 1.25rem; background: rgba(0, 242, 254, 0.04); border: 1px solid rgba(0, 242, 254, 0.22); border-radius: var(--radius-sm); padding: 1rem 1.25rem;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.5rem; flex-wrap:wrap; gap:0.5rem;">
            <div style="display:flex; align-items:center; gap:0.5rem; font-weight:700; color:var(--accent-cyan); font-size:0.95rem;">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
              <span>臨界心率 (LTHR) 運動生理學推導原理</span>
            </div>
            <span class="badge badge-ghost" style="font-family:var(--font-mono); font-size:0.8rem;">
              LTHR (${this.runnerProfile.lthr}) ÷ Max HR (${this.runnerProfile.maxHr}) = ${lthrPctOfMax}%
            </span>
          </div>
          <div style="font-size:0.86rem; color:var(--text-secondary); line-height:1.65;">
            <div>• <strong>公式推導：</strong>跑者臨界心率（<strong>${this.runnerProfile.lthr} bpm</strong>）是由最大心率（<strong>${this.runnerProfile.maxHr} bpm</strong>）乘上 <strong>${lthrPctOfMax}%</strong>（約 <strong>88%</strong>）計算得出（公式：<code>LTHR = Max HR × ${lthrPctOfMax}%</code>）。</div>
            <div>• <strong>生理意義：</strong>此數值為 Zone 4 乳酸門檻天花板，代表體內乳酸生成速率與排除速率剛好平衡的臨界點（舒適的艱難，呼吸節奏 2-2）。日常有氧慢跑應控制在 LTHR 以下，週二門檻跑則嚴格以 ${this.runnerProfile.lthr} bpm 為上限天花板。</div>
            <div>• <strong>實地測量：</strong>亦可透過 30 分鐘全力計時跑測驗（取後 20 分鐘平均心率）實測校準。</div>
          </div>
        </div>

        <div class="data-table-container">
          <div class="mobile-table-scroll-hint">
            <span>👈 左右滑動表格，檢視完整 9 大強度與體感欄位 👉</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>Zone 區間</th>
                <th>訓練強度</th>
                <th>建議配速</th>
                <th>心率目標 (bpm)</th>
                <th>% LTHR</th>
                <th>% Max HR</th>
                <th>體感指標 (RPE 與呼吸)</th>
                <th>2026 實際累積里程</th>
                <th>核心目的與實戰指令</th>
              </tr>
            </thead>
            <tbody>
              ${zones.map(z => {
                const zoneKey = z.zone.toLowerCase().replace(' ', '-');
                const zNum = z.zone.match(/\d+/)?.[0];
                const matchedStat = hrStatsYear.breakdown.find(b => zNum && b.key === `zone${zNum}`);
                const kmDisplay = matchedStat ? `${matchedStat.km} km (${matchedStat.percent}%)` : '-';

                // 計算或呈現 % Max HR
                let pctMaxHrText = z.pctMaxHR || '';
                if (!pctMaxHrText && z.hrTarget) {
                  const nums = z.hrTarget.match(/\d+/g);
                  if (nums && nums.length >= 2) {
                    const p1 = Math.round((parseInt(nums[0], 10) / this.runnerProfile.maxHr) * 100);
                    const p2 = Math.round((parseInt(nums[1], 10) / this.runnerProfile.maxHr) * 100);
                    pctMaxHrText = `${p1}%–${p2}%`;
                  } else if (nums && nums.length === 1) {
                    const p1 = Math.round((parseInt(nums[0], 10) / this.runnerProfile.maxHr) * 100);
                    pctMaxHrText = `≥ ${p1}%`;
                  }
                }

                return `
                  <tr>
                    <td><span class="zone-pill ${zoneKey}">${z.zone}</span></td>
                    <td><strong>${z.name}</strong></td>
                    <td><code style="color: var(--accent-cyan); font-weight:700;">${z.paceGuide || '-'}</code></td>
                    <td><strong style="color: var(--accent-orange);">${z.hrTarget || '-'}</strong></td>
                    <td><span class="badge badge-ghost">${z.pctLTHR || '-'}</span></td>
                    <td style="color: var(--accent-cyan); font-size:0.85rem; font-family:var(--font-mono);">${pctMaxHrText || '-'}</td>
                    <td style="font-size:0.85rem; color:var(--text-primary);">${z.rpe || '-'}</td>
                    <td style="color: var(--accent-lime); font-weight: 700;">${kmDisplay}</td>
                    <td style="font-size:0.85rem; line-height:1.45;">
                      <div>${z.purpose || ''}</div>
                      ${z.tactics ? `<div style="color:var(--text-muted);font-size:0.8rem;margin-top:0.3rem;">📌 ${z.tactics}</div>` : ''}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;

    // 繪製心率專頁圖表 (月度雙圓餅圖 + 全年長條圖 + 有氧解耦趨勢圖)
    this.renderFullZonesCharts(hrStatsYear, hrStatsPrev, hrStatsCurr);
    this.renderDecouplingTrendChart(logs);
  }

  /**
   * 繪製長距離有氧解耦率趨勢折線圖
   */
  renderDecouplingTrendChart(logs = []) {
    const canvas = document.getElementById('zonesDecouplingCanvas');
    if (!canvas || !window.Chart) return;

    if (this.decouplingChartInstance) {
      this.decouplingChartInstance.destroy();
      this.decouplingChartInstance = null;
    }

    const trend = extractDecouplingTrend(logs, 16);
    if (trend.length === 0) {
      const parent = canvas.parentElement;
      if (parent) {
        parent.innerHTML = `<div style="text-align:center; padding:3rem 1rem; color:var(--text-muted);">尚無足夠的 ≥ 6km 有氧分段紀錄可繪製解耦趨勢</div>`;
      }
      return;
    }

    const ctx = canvas.getContext('2d');
    this.decouplingChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: trend.map(t => `${t.date.slice(5)} (${t.distanceKm.toFixed(1)}k)`),
        datasets: [
          {
            label: '後半程心率漂移 (%)',
            data: trend.map(t => t.decouplingPct),
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.14)',
            fill: true,
            tension: 0.3,
            pointRadius: 5,
            pointBackgroundColor: trend.map(t => t.status.color),
            pointBorderColor: '#0f172a',
            pointBorderWidth: 1.5
          },
          {
            label: '5% 穩固門檻',
            data: trend.map(() => 5),
            borderColor: 'rgba(16, 185, 129, 0.65)',
            borderDash: [6, 4],
            borderWidth: 1.5,
            pointRadius: 0,
            fill: false
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#94a3b8' } },
          tooltip: {
            callbacks: {
              afterLabel: (context) => {
                const item = trend[context.dataIndex];
                return item && context.datasetIndex === 0 ? `${item.activityName} (${item.status.label})` : '';
              }
            }
          }
        },
        scales: {
          x: { ticks: { color: '#94a3b8', maxRotation: 35 }, grid: { color: 'rgba(148,163,184,0.08)' } },
          y: {
            ticks: { color: '#94a3b8', callback: v => `${v}%` },
            grid: { color: 'rgba(148,163,184,0.1)' }
          }
        }
      }
    });
  }

  /**
   * 渲染 Strava 風格「週跑量日誌 (Weekly Training Log)」
   * 包含：Jack Daniels 強度著色泡泡、距離/時間/負荷切換、WoW 週增減、Hover 詳情、點擊分段彈窗、右側年月快速導覽
   */
  renderWeeklyLogView() {
    if (this.weeklyLogObserver) {
      this.weeklyLogObserver.disconnect();
      this.weeklyLogObserver = null;
    }

    const logs = this.data.logs || [];
    logs.forEach(l => {
      l.workoutType = classifyWorkoutType(l.activityName);
    });

    const metric = this.weeklyLogMetric || 'distance';
    const workoutFilter = this.weeklyLogFilter || 'ALL';
    const data = buildWeeklyTrainingLog(logs, {
      metric,
      workoutFilter,
      referenceDate: new Date()
    });

    const { weeks, scaleMax, timeline, summary } = data;

    if (!this.weeklyLogExpandedYear && timeline.length > 0) {
      this.weeklyLogExpandedYear = timeline[0].year;
    }

    const escapeHtml = (str) => String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    const formatDurationCompact = (sec) => {
      if (!sec || sec <= 0) return '0m';
      const totalMin = Math.round(sec / 60);
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
      return `${m}m`;
    };

    const formatBubbleValue = (day) => {
      if (metric === 'duration') {
        return { main: formatDurationCompact(day.totalDurationSec), unit: '' };
      }
      if (metric === 'load') {
        return { main: `${day.totalLoad}`, unit: 'Load' };
      }
      const distStr = day.totalDistanceKm >= 10
        ? (Math.round(day.totalDistanceKm * 10) / 10).toString()
        : (Math.round(day.totalDistanceKm * 10) / 10).toString();
      return { main: distStr, unit: '公里' };
    };

    const formatWeekTotal = (w) => {
      if (metric === 'duration') {
        const totalMin = Math.round(w.totalDurationSec / 60);
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        return {
          label: '總時間',
          value: h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} 分鐘`
        };
      }
      if (metric === 'load') {
        return {
          label: '總負荷',
          value: `${w.totalLoad} Load`
        };
      }
      return {
        label: '總距離',
        value: `${w.totalDistanceKm.toFixed(2)} <span class="wlog-unit">公里</span>`
      };
    };

    const hexToRgba = (hex, alpha) => {
      const clean = (hex || '#10B981').replace('#', '');
      const r = parseInt(clean.substring(0, 2), 16) || 16;
      const g = parseInt(clean.substring(2, 4), 16) || 185;
      const b = parseInt(clean.substring(4, 6), 16) || 129;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    };

    const legendTypes = ['EASY', 'MARATHON', 'THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE', 'TEST'];
    const legendHtml = legendTypes.map(key => {
      const cfg = WORKOUT_TYPE_CONFIG[key];
      const isActive = workoutFilter === key;
      return `
        <button type="button" class="wlog-legend-chip ${isActive ? 'active' : ''}" data-filter="${key}" title="點擊篩選：${cfg.label}">
          <span class="wlog-legend-dot" style="background:${cfg.color}; box-shadow: 0 0 8px ${hexToRgba(cfg.color, 0.7)};"></span>
          <span>${cfg.code} ${cfg.shortLabel === cfg.code ? '' : cfg.label.replace(/^[A-Za-z]+\s*/, '')}</span>
        </button>
      `;
    }).join('');

    const weekdayHeaders = [
      { full: '星期一', short: '一' },
      { full: '星期二', short: '二' },
      { full: '星期三', short: '三' },
      { full: '星期四', short: '四' },
      { full: '星期五', short: '五' },
      { full: '星期六', short: '六' },
      { full: '星期日', short: '日' }
    ];

    // 建構每週列 HTML（包含跨年分隔標頭）
    let prevYear = weeks.length > 0 ? weeks[0].weekYear : null;
    const rowsHtml = weeks.map((w, idx) => {
      let yearDividerHtml = '';
      if (idx > 0 && w.weekYear !== prevYear) {
        yearDividerHtml = `
          <div class="wlog-year-divider" data-year="${w.weekYear}">
            <span class="wlog-year-divider-badge">${w.weekYear}</span>
            <span class="wlog-year-divider-line"></span>
          </div>
        `;
      }
      prevYear = w.weekYear;

      const totalInfo = formatWeekTotal(w);

      // WoW 週增減標籤
      let wowHtml = '';
      if (w.isCurrentWeek) {
        if (w.wowDeltaPct !== null) {
          const sign = w.wowDeltaPct > 0 ? '+' : '';
          const cls = w.wowDeltaPct > 15 ? 'wow-warn' : w.wowDeltaPct >= 0 ? 'wow-up' : 'wow-down';
          wowHtml = `<span class="wlog-wow-badge ${cls}" title="相較上週變化（本週進行中）">本週 ${sign}${w.wowDeltaPct}%</span>`;
        } else {
          wowHtml = `<span class="wlog-wow-badge wow-live">本週進行中</span>`;
        }
      } else if (w.wowDeltaPct !== null) {
        const sign = w.wowDeltaPct > 0 ? '+' : '';
        const cls = w.wowDeltaPct > 15 ? 'wow-warn' : w.wowDeltaPct >= 0 ? 'wow-up' : 'wow-down';
        const warnIcon = w.wowDeltaPct > 15 ? '⚠ ' : '';
        wowHtml = `<span class="wlog-wow-badge ${cls}" title="相較前一週變化${w.wowDeltaPct > 15 ? '（超過 15% 增量提醒）' : ''}">${warnIcon}${sign}${w.wowDeltaPct}% vs 上週</span>`;
      } else if (w.runCount > 0) {
        wowHtml = `<span class="wlog-wow-badge wow-neutral">${w.runCount} 次訓練</span>`;
      }

      const cellsHtml = w.days.map(day => {
        if (day.activities.length === 0) {
          if (day.isToday) {
            return `
              <div class="wlog-day-cell is-today">
                <span class="wlog-today-label">今天</span>
                <span class="wlog-today-arrow" aria-hidden="true">▲</span>
              </div>
            `;
          }
          if (day.isFuture) {
            return `<div class="wlog-day-cell is-future"></div>`;
          }
          return `
            <div class="wlog-day-cell is-rest">
              <span class="wlog-rest-text">休息</span>
            </div>
          `;
        }

        const primary = day.primaryActivity;
        const ratio = scaleMax > 0 ? Math.min(1, Math.max(0, day.metricValue / scaleMax)) : 0.4;
        // 面積與數值成正比 (sqrt scaling)，直徑範圍 48px ~ 86px
        const diameter = Math.round(48 + 38 * Math.sqrt(ratio));
        const bubbleVal = formatBubbleValue(day);
        const color = day.primaryColor || '#10B981';
        const multiCount = day.activities.length;
        const typeCfg = WORKOUT_TYPE_CONFIG[day.primaryTypeKey] || WORKOUT_TYPE_CONFIG.GENERAL;

        const tooltipLines = day.activities.map(act => {
          const paceText = act.paceAvg && act.paceAvg !== '-:--' ? `${act.paceAvg}/km` : '--';
          const hrText = act.hrAvg ? `${Math.round(act.hrAvg)} bpm` : '--';
          const durText = formatDurationCompact(act.durationMovingSec || act.durationTotalSec);
          const loadText = act.trainingLoad ? ` · Load ${Math.round(act.trainingLoad)}` : '';
          return `
            <div class="wlog-tip-item">
              <div class="wlog-tip-title">${escapeHtml(act.activityName || '跑步訓練')}</div>
              <div class="wlog-tip-stats">${act.distanceKm.toFixed(2)} km · ${durText} · ${paceText} · ♥ ${hrText}${loadText}</div>
            </div>
          `;
        }).join('');

        return `
          <div class="wlog-day-cell has-activity ${day.isToday ? 'is-today' : ''}">
            ${day.isToday ? '<span class="wlog-today-pill">今天</span>' : ''}
            <button
              type="button"
              class="wlog-bubble-btn"
              data-activity-id="${escapeHtml(primary.activityId)}"
              style="
                --bubble-size: ${diameter}px;
                --bubble-color: ${color};
                --bubble-bg: ${hexToRgba(color, 0.24)};
                --bubble-bg-hover: ${hexToRgba(color, 0.38)};
                --bubble-glow: ${hexToRgba(color, 0.35)};
              "
              aria-label="${escapeHtml(primary.activityName)} ${day.totalDistanceKm} 公里"
            >
              <span class="wlog-bubble-main">${bubbleVal.main}</span>
              ${bubbleVal.unit ? `<span class="wlog-bubble-unit">${bubbleVal.unit}</span>` : ''}
              ${multiCount > 1 ? `<span class="wlog-bubble-multi" title="當日共 ${multiCount} 筆活動">×${multiCount}</span>` : ''}
            </button>
            <div class="wlog-activity-name" title="${escapeHtml(primary.activityName)}">${escapeHtml(primary.activityName || typeCfg.label)}</div>
            <div class="wlog-tooltip" role="tooltip">
              <div class="wlog-tip-head">
                <span class="wlog-tip-date">${day.dateKey}</span>
                <span class="wlog-tip-type" style="color:${color}">${typeCfg.label}</span>
              </div>
              ${tooltipLines}
              <div class="wlog-tip-hint">點擊泡泡檢視每公里分段 →</div>
            </div>
          </div>
        `;
      }).join('');

      return `
        ${yearDividerHtml}
        <div class="wlog-week-row ${w.isCurrentWeek ? 'is-current-week' : ''}" id="week-${w.weekKey}" data-week-key="${w.weekKey}" data-month="${w.monthKey}" data-year="${w.weekYear}">
          <div class="wlog-week-summary">
            <div class="wlog-week-range">${w.rangeLabel}</div>
            <div class="wlog-week-metric-label">${totalInfo.label}</div>
            <div class="wlog-week-total">${totalInfo.value}</div>
            <div class="wlog-week-meta">${wowHtml}</div>
          </div>
          <div class="wlog-days-grid">
            ${cellsHtml}
          </div>
        </div>
      `;
    }).join('');

    // 右側年月快速跳轉列 HTML
    const activeMonthKey = weeks[0]?.monthKey || '';
    const timelineHtml = timeline.map(yGroup => {
      const isExpanded = yGroup.year === this.weeklyLogExpandedYear;
      const firstAnchor = yGroup.months[0]?.anchorWeekKey || '';
      const monthsHtml = yGroup.months.map(m => `
        <button
          type="button"
          class="wlog-rail-month ${m.monthKey === activeMonthKey ? 'active' : ''}"
          data-anchor="${m.anchorWeekKey}"
          data-month="${m.monthKey}"
        >${m.label}</button>
      `).join('');

      return `
        <div class="wlog-rail-year-group ${isExpanded ? 'expanded' : ''}" data-year="${yGroup.year}">
          <button type="button" class="wlog-rail-year" data-year="${yGroup.year}" data-anchor="${firstAnchor}">${yGroup.year}</button>
          <div class="wlog-rail-months">
            ${monthsHtml}
          </div>
        </div>
      `;
    }).join('');

    // 手機版快速跳轉選單選項
    const mobileJumpOptions = timeline.map(yGroup => {
      const opts = yGroup.months.map(m =>
        `<option value="${m.anchorWeekKey}">${yGroup.year} 年 ${m.label}</option>`
      ).join('');
      return `<optgroup label="${yGroup.year}">${opts}</optgroup>`;
    }).join('');

    const html = `
      <div class="wlog-page">
        <!-- 頂部控制列：篩選器 + 指標切換 + 強度圖例 -->
        <section class="wlog-toolbar card">
          <div class="wlog-toolbar-top">
            <div class="wlog-controls">
              <div class="wlog-select-wrap">
                <label class="wlog-select-label" for="wlogFilterSelect">訓練強度</label>
                <select id="wlogFilterSelect" class="form-control wlog-select">
                  <option value="ALL" ${workoutFilter === 'ALL' ? 'selected' : ''}>全部強度 (${logs.length})</option>
                  ${legendTypes.map(key => {
                    const cfg = WORKOUT_TYPE_CONFIG[key];
                    return `<option value="${key}" ${workoutFilter === key ? 'selected' : ''}>${cfg.label}</option>`;
                  }).join('')}
                </select>
              </div>

              <div class="wlog-select-wrap">
                <label class="wlog-select-label" for="wlogMetricSelect">顯示指標</label>
                <select id="wlogMetricSelect" class="form-control wlog-select">
                  <option value="distance" ${metric === 'distance' ? 'selected' : ''}>距離 (公里)</option>
                  <option value="duration" ${metric === 'duration' ? 'selected' : ''}>時間 (小時/分鐘)</option>
                  <option value="load" ${metric === 'load' ? 'selected' : ''}>訓練負荷 (Load)</option>
                </select>
              </div>

              <div class="wlog-select-wrap wlog-mobile-jump-wrap">
                <label class="wlog-select-label" for="wlogMobileJumpSelect">跳至月份</label>
                <select id="wlogMobileJumpSelect" class="form-control wlog-select">
                  ${mobileJumpOptions}
                </select>
              </div>
            </div>

            <div class="wlog-summary-pills">
              <div class="wlog-mini-stat">
                <span class="wlog-mini-label">${summary.latestYear} 累積</span>
                <strong class="wlog-mini-val">${summary.ytdDistance} km</strong>
              </div>
              <div class="wlog-mini-stat">
                <span class="wlog-mini-label">平均週量</span>
                <strong class="wlog-mini-val">${summary.avgWeeklyKm} km</strong>
              </div>
              <div class="wlog-mini-stat">
                <span class="wlog-mini-label">最高單週</span>
                <strong class="wlog-mini-val">${summary.maxWeekKm} km</strong>
              </div>
            </div>
          </div>

          <div class="wlog-legend-row">
            <button type="button" class="wlog-legend-chip ${workoutFilter === 'ALL' ? 'active' : ''}" data-filter="ALL">
              <span class="wlog-legend-dot" style="background: linear-gradient(135deg, #10B981, #00F2FE, #FF6B4A);"></span>
              <span>全部</span>
            </button>
            ${legendHtml}
          </div>
        </section>

        <!-- 主內容區：左側週曆表格 + 右側年月快跳導覽列 -->
        <div class="wlog-body-layout">
          <section class="wlog-calendar-card card">
            <div class="wlog-calendar-header">
              <div class="wlog-header-year" id="wlogStickyYear">${summary.latestYear}</div>
              <div class="wlog-header-days">
                ${weekdayHeaders.map(d => `
                  <div class="wlog-header-day">
                    <span class="wlog-day-full">${d.full}</span>
                    <span class="wlog-day-short">${d.short}</span>
                  </div>
                `).join('')}
              </div>
            </div>

            <div class="wlog-weeks-list" id="wlogWeeksList">
              ${weeks.length > 0 ? rowsHtml : `
                <div class="wlog-empty-state">
                  <div class="wlog-empty-icon">🏃</div>
                  <div>目前篩選條件下尚無跑步紀錄</div>
                </div>
              `}
            </div>
          </section>

          <aside class="wlog-timeline-rail" id="wlogTimelineRail" aria-label="年份與月份快速跳轉">
            ${timelineHtml}
          </aside>
        </div>
      </div>
    `;

    this.dom.pageContent.innerHTML = html;

    // 綁定互動事件
    const filterSelect = document.getElementById('wlogFilterSelect');
    if (filterSelect) {
      filterSelect.addEventListener('change', (e) => {
        this.weeklyLogFilter = e.target.value;
        this.renderWeeklyLogView();
      });
    }

    const metricSelect = document.getElementById('wlogMetricSelect');
    if (metricSelect) {
      metricSelect.addEventListener('change', (e) => {
        this.weeklyLogMetric = e.target.value;
        this.renderWeeklyLogView();
      });
    }

    // 強度圖例點擊快速篩選
    document.querySelectorAll('.wlog-legend-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetFilter = btn.getAttribute('data-filter');
        this.weeklyLogFilter = (this.weeklyLogFilter === targetFilter && targetFilter !== 'ALL') ? 'ALL' : targetFilter;
        this.renderWeeklyLogView();
      });
    });

    // 點擊泡泡開啟每公里分段彈窗
    document.querySelectorAll('.wlog-bubble-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-activity-id');
        if (id) this.openLapSplitsModal(id);
      });
    });

    // 捲動跳轉輔助函數
    const scrollToWeekAnchor = (weekKey) => {
      if (!weekKey) return;
      const targetEl = document.getElementById(`week-${weekKey}`);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    // 右側年份點擊（展開並捲動）
    document.querySelectorAll('.wlog-rail-year').forEach(btn => {
      btn.addEventListener('click', () => {
        const yr = parseInt(btn.getAttribute('data-year'), 10);
        const anchor = btn.getAttribute('data-anchor');
        this.weeklyLogExpandedYear = yr;
        document.querySelectorAll('.wlog-rail-year-group').forEach(grp => {
          grp.classList.toggle('expanded', parseInt(grp.getAttribute('data-year'), 10) === yr);
        });
        scrollToWeekAnchor(anchor);
      });
    });

    // 右側月份點擊（平滑捲動並高亮）
    document.querySelectorAll('.wlog-rail-month').forEach(btn => {
      btn.addEventListener('click', () => {
        const anchor = btn.getAttribute('data-anchor');
        const monthKey = btn.getAttribute('data-month');
        document.querySelectorAll('.wlog-rail-month').forEach(m => {
          m.classList.toggle('active', m.getAttribute('data-month') === monthKey);
        });
        scrollToWeekAnchor(anchor);
      });
    });

    // 手機版月份快速跳轉
    const mobileJump = document.getElementById('wlogMobileJumpSelect');
    if (mobileJump) {
      mobileJump.addEventListener('change', (e) => {
        scrollToWeekAnchor(e.target.value);
      });
    }

    // Scroll-spy：隨著捲動自動更新右側高亮月份與上方年份標頭
    const weekRows = document.querySelectorAll('.wlog-week-row');
    const stickyYearEl = document.getElementById('wlogStickyYear');
    if (weekRows.length > 0 && 'IntersectionObserver' in window) {
      this.weeklyLogObserver = new IntersectionObserver((entries) => {
        const visible = entries
          .filter(e => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length === 0) return;

        const topRow = visible[0].target;
        const mKey = topRow.getAttribute('data-month');
        const yr = parseInt(topRow.getAttribute('data-year'), 10);

        if (stickyYearEl && yr) {
          stickyYearEl.textContent = String(yr);
        }
        if (yr && yr !== this.weeklyLogExpandedYear) {
          this.weeklyLogExpandedYear = yr;
          document.querySelectorAll('.wlog-rail-year-group').forEach(grp => {
            grp.classList.toggle('expanded', parseInt(grp.getAttribute('data-year'), 10) === yr);
          });
        }
        if (mKey) {
          document.querySelectorAll('.wlog-rail-month').forEach(m => {
            m.classList.toggle('active', m.getAttribute('data-month') === mKey);
          });
        }
      }, {
        root: null,
        rootMargin: '-12% 0px -72% 0px',
        threshold: 0.05
      });

      weekRows.forEach(row => this.weeklyLogObserver.observe(row));
    }
  }

  /**
   * 渲染課表追蹤頁 (Task T-12 課表計畫 vs 實際深度比對與月份過濾)
   */
  renderScheduleView() {
    const rawSchedule = this.data.schedule || [];
    const logs = this.data.logs || [];
    const refDate = new Date();

    // 1. 依據使用者選擇的時間窗口過濾 (預設：本月與下月)
    const filteredSchedule = filterScheduleByScope(rawSchedule, this.scheduleScope, refDate);

    // 2. 對每一筆課表項目執行「計畫 vs 實際」動態對齊與狀態判定
    const evaluatedItems = filteredSchedule.map(s => evaluateScheduleItem(s, logs, refDate));

    // 3. 彙總目前可見範圍的宏觀執行成效 KPI
    const summary = calculateScheduleSummary(evaluatedItems);

    // 4. 計算倒數決戰天數 (動態偵測目標測驗/賽事)
    const milestone = detectTargetMilestone(rawSchedule, logs, refDate);
    const diffDays = Math.max(0, milestone.diffDays);

    const curMonth = refDate.getMonth() + 1;
    let nextMonth = curMonth + 1;
    let nextYear = refDate.getFullYear();
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }

    // 範圍標籤文字
    const scopeLabels = {
      'current_and_next': `🌟 本月與下月 (${curMonth}月 ~ ${nextMonth}月)`,
      'current_month': `📅 ${refDate.getFullYear()} 年 ${curMonth} 月`,
      'next_month': `📅 ${nextYear} 年 ${nextMonth} 月`,
      'all': '📜 全週期課表'
    };

    this.dom.pageContent.innerHTML = `
      <!-- 4 大課表執行成效 KPI 指標卡 (Task T-12) -->
      <section class="schedule-kpi-grid">
        <div class="schedule-kpi-card">
          <span class="kpi-label">總跑量達成率</span>
          <div class="kpi-val" style="color: ${summary.overallRatio >= 90 ? 'var(--accent-lime)' : summary.overallRatio >= 70 ? 'var(--accent-orange)' : 'var(--accent-danger)'};">
            ${summary.overallRatio}%
          </div>
          <span class="kpi-sub">實際跑量 ${summary.totalActualKm} km / 計畫 ${summary.totalTargetKm} km</span>
        </div>

        <div class="schedule-kpi-card">
          <span class="kpi-label">課表執行堂數比</span>
          <div class="kpi-val" style="color: var(--accent-cyan);">
            ${summary.completedWorkouts} <small style="font-size:1.05rem;color:var(--text-muted)">/ ${summary.totalWorkouts} 堂</small>
          </div>
          <span class="kpi-sub">已跑 ${summary.completedWorkouts} 堂 | 缺席 ${summary.missedWorkouts} 堂 | 待執行 ${summary.upcomingWorkouts} 堂</span>
        </div>

        <div class="schedule-kpi-card">
          <span class="kpi-label">質量課 (Q/LSD) 落實度</span>
          <div class="kpi-val" style="color: var(--accent-purple);">
            ${summary.qualityComplianceRatio}%
          </div>
          <span class="kpi-sub">門檻跑與長距離已落實 ${summary.qualityWorkoutsActual} / ${summary.qualityWorkoutsTarget} 堂</span>
        </div>

        <div class="schedule-kpi-card">
          <span class="kpi-label">決戰測驗倒數</span>
          <div class="kpi-val" style="color: var(--accent-orange);">
            ${diffDays} <small style="font-size:1.05rem;color:var(--text-muted)">天</small>
          </div>
          <span class="kpi-sub">${milestone.targetName.replace(/^🎯\s*/, '')}</span>
        </div>
      </section>

      <!-- 課表主卡片 -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">倒數週課表「計畫 vs 實際」對比 (Task T-12)</h2>
            <small class="text-muted">當前範圍：${scopeLabels[this.scheduleScope]} (共 ${evaluatedItems.length} 堂課表)</small>
          </div>

          <!-- 月份時間窗口切換膠囊按鈕 (需求 1) -->
          <div class="pill-group" id="scheduleScopePillGroup">
            <button class="pill-btn ${this.scheduleScope === 'current_and_next' ? 'active' : ''}" data-scope="current_and_next">🌟 本月與下月</button>
            <button class="pill-btn ${this.scheduleScope === 'current_month' ? 'active' : ''}" data-scope="current_month">${curMonth} 月份</button>
            <button class="pill-btn ${this.scheduleScope === 'next_month' ? 'active' : ''}" data-scope="next_month">${nextMonth} 月份</button>
            <button class="pill-btn ${this.scheduleScope === 'all' ? 'active' : ''}" data-scope="all">全週期</button>
          </div>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th style="min-width:70px;">週次</th>
                <th style="min-width:110px;">預定日期</th>
                <th style="min-width:160px;">課表名稱</th>
                <th style="min-width:80px;">強度</th>
                <th style="min-width:85px;">計畫目標</th>
                <th style="min-width:160px;">實際執行 (ACT)</th>
                <th style="min-width:115px;">執行狀態</th>
                <th style="min-width:150px;">實跑日誌對標</th>
                <th>備註與執行重點</th>
              </tr>
            </thead>
            <tbody>
              ${evaluatedItems.length === 0 ? `
                <tr>
                  <td colspan="9" style="text-align:center; padding: 2.5rem 1rem; color:var(--text-muted);">
                    此時間範圍內無安排訓練課表。
                  </td>
                </tr>
              ` : evaluatedItems.map(item => {
                const ratio = item.completionRatio;
                const statusInfo = item.status;
                const fillWidth = Math.min(100, ratio);
                const tagClass = item.tags === 'Q' ? 'badge-threshold' : item.tags === 'L' ? 'badge-marathon' : 'badge-easy';
                const tagLabel = item.tags === 'Q' ? 'Q 門檻質量' : item.tags === 'L' ? 'L 長距離' : 'E 輕鬆有氧';

                let deltaTag = '';
                if (item.status.key === 'MISSED') {
                  deltaTag = `<span class="schedule-delta-tag delta-zero">未執行 (-${item.targetKm}k)</span>`;
                } else if (item.status.key === 'UPCOMING') {
                  deltaTag = `<span class="schedule-delta-tag delta-zero">待執行</span>`;
                } else if (item.deltaKm >= 0) {
                  deltaTag = `<span class="schedule-delta-tag ${ratio > 115 ? 'delta-over' : 'delta-matched'}">+${item.deltaKm} km (${ratio}%)</span>`;
                } else {
                  deltaTag = `<span class="schedule-delta-tag delta-under">${item.deltaKm} km (${ratio}%)</span>`;
                }

                // 實跑日誌按鈕
                let matchedLogCell = '<span style="color:var(--text-muted); font-size:0.75rem;">-</span>';
                if (item.matchedLog) {
                  matchedLogCell = `
                    <button class="schedule-log-chip btn-schedule-splits" data-id="${item.matchedLog.activityId}" title="點擊檢視實跑分段折線圖">
                      <span>⚡ ${item.matchedLog.distanceKm}k</span>
                      <small style="opacity:0.8;">(${item.matchedLog.paceAvg})</small>
                    </button>
                  `;
                }

                return `
                  <tr style="${item.status.key === 'MISSED' ? 'opacity: 0.65;' : ''}">
                    <td><strong>${item.week}</strong></td>
                    <td>
                      <code>${item.date}</code>
                      <div style="font-size:0.72rem; color:var(--text-muted);">${item.day}</div>
                    </td>
                    <td><strong>${item.name}</strong></td>
                    <td><span class="badge ${tagClass}" style="font-size:0.7rem;">${tagLabel}</span></td>
                    <td style="font-weight:700; color:var(--text-primary);">${item.targetKm} km</td>
                    <td>
                      <!-- 微型進度條與差值對照 (需求 2) -->
                      <div class="schedule-compare-cell">
                        <div class="schedule-numbers-row">
                          <strong style="color: ${item.actualKm > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)'};">${item.actualKm > 0 ? item.actualKm + ' km' : '-'}</strong>
                          ${deltaTag}
                        </div>
                        <div class="schedule-progress-track">
                          <div class="schedule-progress-fill" style="width: ${fillWidth}%; background: ${statusInfo.color};"></div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span class="badge ${statusInfo.badgeClass}" style="font-size:0.72rem; padding: 0.2rem 0.5rem;" title="${statusInfo.desc}">
                        ${statusInfo.label}
                      </span>
                    </td>
                    <td>${matchedLogCell}</td>
                    <td style="font-size:0.82rem; color:var(--text-secondary);">${item.notes || '-'}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;

    // 綁定月份過濾膠囊按鈕 (需求 1)
    document.querySelectorAll('#scheduleScopePillGroup .pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const newScope = e.currentTarget.getAttribute('data-scope');
        if (newScope && newScope !== this.scheduleScope) {
          this.scheduleScope = newScope;
          this.renderScheduleView();
        }
      });
    });

    // 綁定點擊實跑活動直接開啟 T-11 折線圖彈窗
    document.querySelectorAll('.btn-schedule-splits').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        this.openLapSplitsModal(id);
      });
    });
  }

  /**
   * 渲染生涯榮譽與時光機頁面 (Lifetime Stats / PR Podiums / All-Time Bests / Heatmap / Time Machine)
   */
  renderCareerView() {
    const logs = this.data.logs || [];
    const podiums = extractDistancePodiums(logs);
    const bests = extractAllTimeBests(logs);
    const heatmap = buildYearlyHeatmapData(logs, this.careerHeatmapYear);
    this.careerHeatmapYear = heatmap.year;
    const timeMachine = extractTimeMachineWeeks(logs, new Date());

    const medalIcons = ['🥇', '🥈', '🥉'];
    const medalLabels = ['金牌', '銀牌', '銅牌'];
    const medalColors = ['#facc15', '#cbd5e1', '#f59e0b'];
    const heatmapColors = [
      'rgba(148, 163, 184, 0.12)', // 0: 無紀錄
      'rgba(16, 185, 129, 0.30)',  // 1: < 6km
      'rgba(16, 185, 129, 0.55)',  // 2: 6~12km
      'rgba(16, 185, 129, 0.80)',  // 3: 12~20km
      '#10b981'                    // 4: >= 20km
    ];
    const monthNames = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

    const bestCards = [
      {
        icon: '⚡',
        label: '史上最快單公里',
        value: bests.fastestKm ? bests.fastestKm.display : '-',
        sub: bests.fastestKm ? `${bests.fastestKm.date} · ${bests.fastestKm.activityName} (${bests.fastestKm.lapLabel})` : '尚無分段紀錄',
        id: bests.fastestKm?.activityId,
        color: 'var(--accent-cyan)'
      },
      {
        icon: '📏',
        label: '最長單次距離',
        value: bests.longestDist ? bests.longestDist.display : '-',
        sub: bests.longestDist ? `${bests.longestDist.date} · ${bests.longestDist.activityName}` : '-',
        id: bests.longestDist?.activityId,
        color: 'var(--accent-lime)'
      },
      {
        icon: '⏱️',
        label: '最長單次時間',
        value: bests.longestTime ? bests.longestTime.display : '-',
        sub: bests.longestTime ? `${bests.longestTime.date} · ${bests.longestTime.activityName}` : '-',
        id: bests.longestTime?.activityId,
        color: 'var(--accent-purple)'
      },
      {
        icon: '⛰️',
        label: '單次最高爬升',
        value: bests.highestElev ? bests.highestElev.display : '-',
        sub: bests.highestElev ? `${bests.highestElev.date} · ${bests.highestElev.activityName}` : '-',
        id: bests.highestElev?.activityId,
        color: 'var(--accent-orange)'
      },
      {
        icon: '🔥',
        label: '單次最高負荷',
        value: bests.highestLoad ? bests.highestLoad.display : '-',
        sub: bests.highestLoad ? `${bests.highestLoad.date} · ${bests.highestLoad.activityName}` : '-',
        id: bests.highestLoad?.activityId,
        color: '#ef4444'
      },
      {
        icon: '📅',
        label: '單月最高跑量王',
        value: bests.bestMonth ? `${bests.bestMonth.km} km` : '-',
        sub: bests.bestMonth ? `${bests.bestMonth.ym} (共 ${bests.bestMonth.count} 趟)` : '-',
        id: null,
        color: 'var(--accent-gold)'
      },
      {
        icon: '🔗',
        label: '最長連續訓練週數',
        value: `${bests.longestStreakWeeks} 週`,
        sub: '週週不斷練的最高連續紀錄',
        id: null,
        color: '#38bdf8'
      }
    ];

    this.dom.pageContent.innerHTML = `
      <!-- 1. 4 大距離 PR 金銀銅頒獎台 -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">🏆 個人最佳成績榮譽榜 (5K / 10K / 半馬 / 全馬 金銀銅)</h2>
            <small class="text-muted">自動掃描完賽成績與每公里分段滑動視窗（如全馬賽中跑出的最快半馬/10K/5K 也會被納入！點擊可檢視詳情）</small>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:1rem;">
          ${['5K', '10K', 'HM', 'FM'].map(key => {
            const cat = podiums[key];
            return `
              <div style="background:rgba(15,23,42,0.55); border:1px solid var(--border-color); border-radius:12px; padding:1rem;">
                <div style="font-weight:700; font-size:0.95rem; color:var(--text-primary); margin-bottom:0.75rem; display:flex; justify-content:space-between; align-items:center;">
                  <span>${cat.title}</span>
                  <span class="text-muted" style="font-size:0.74rem;">Top 3</span>
                </div>
                ${cat.podium.length === 0 ? `
                  <div class="text-muted" style="font-size:0.82rem; padding:1rem 0; text-align:center;">尚無足夠距離紀錄</div>
                ` : `
                  <div style="display:flex; flex-direction:column; gap:0.55rem;">
                    ${cat.podium.map((item, idx) => `
                      <div class="career-open-modal" data-id="${item.activityId}" style="cursor:pointer; background:var(--bg-card); border:1px solid var(--border-color); border-left:3px solid ${medalColors[idx]}; border-radius:8px; padding:0.6rem 0.75rem; transition:transform 0.15s ease;">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
                          <span style="font-weight:700; font-size:0.86rem; color:${medalColors[idx]};">${medalIcons[idx]} ${medalLabels[idx]}</span>
                          <strong style="font-family:var(--font-mono); font-size:1.05rem; color:var(--accent-cyan);">${item.timeStr}</strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.76rem; color:var(--text-secondary); margin-top:0.25rem;">
                          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:155px;" title="${item.activityName}">${item.activityName}</span>
                          <span style="font-family:var(--font-mono);">${item.avgPaceStr}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.7rem; color:var(--text-muted); margin-top:0.2rem;">
                          <span>${item.date}</span>
                          <span style="color:${item.sourceType === 'split' ? 'var(--accent-gold)' : 'var(--accent-lime)'};">${item.sourceLabel}</span>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                `}
              </div>
            `;
          }).join('')}
        </div>
      </section>

      <!-- 3. 「單場之最」極限紀錄牆 -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">⚡ 「單場之最」生涯極限紀錄牆 (All-Time Bests)</h2>
            <small class="text-muted">橫跨所有年份的個人極限突破瞬間（點擊單場紀錄可打開分段圖）</small>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:0.85rem;">
          ${bestCards.map(b => `
            <div ${b.id ? `class="career-open-modal" data-id="${b.id}" style="cursor:pointer;` : 'style="'} background:rgba(15,23,42,0.55); border:1px solid var(--border-color); border-radius:10px; padding:0.85rem 1rem;">
              <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:0.3rem;">${b.icon} ${b.label}</div>
              <div style="font-size:1.35rem; font-weight:800; font-family:var(--font-mono); color:${b.color};">${b.value}</div>
              <div style="font-size:0.75rem; color:var(--text-secondary); margin-top:0.3rem; line-height:1.4;">${b.sub}</div>
            </div>
          `).join('')}
        </div>
      </section>

      <!-- 4. GitHub 風格年度跑步熱力圖 -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">🟩 ${heatmap.year} 年度跑步足跡熱力圖</h2>
            <small class="text-muted">${heatmap.year} 年共出勤 <strong>${heatmap.activeDays}</strong> 天，累積 <strong>${heatmap.totalKm} km</strong>（點擊有紀錄的綠格可檢視活動）</small>
          </div>
          <div class="pill-group" id="careerHeatmapYearPills">
            ${heatmap.availableYears.map(y => `
              <button type="button" class="pill-btn ${y === heatmap.year ? 'active' : ''}" data-year="${y}">${y}</button>
            `).join('')}
          </div>
        </div>

        <div style="overflow-x:auto; padding-bottom:0.5rem;">
          <div style="display:inline-flex; flex-direction:column; gap:0.35rem; min-width:740px;">
            <div style="display:grid; grid-template-columns: repeat(${heatmap.weeks.length}, 13px); gap:3px; font-size:0.68rem; color:var(--text-muted); padding-left:22px;">
              ${heatmap.weeks.map((col, wIdx) => {
                const firstDay = col.find(c => !c.empty);
                if (!firstDay) return '<span></span>';
                const prevColFirst = wIdx > 0 ? heatmap.weeks[wIdx - 1].find(c => !c.empty) : null;
                const showMonth = !prevColFirst || prevColFirst.month !== firstDay.month;
                return `<span>${showMonth ? monthNames[firstDay.month] : ''}</span>`;
              }).join('')}
            </div>

            <div style="display:flex; gap:4px; align-items:flex-start;">
              <div style="display:grid; grid-template-rows: repeat(7, 13px); gap:3px; font-size:0.65rem; color:var(--text-muted); width:18px; text-align:right; line-height:13px;">
                <span></span><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span>
              </div>
              <div style="display:flex; gap:3px;">
                ${heatmap.weeks.map(col => `
                  <div style="display:grid; grid-template-rows: repeat(7, 13px); gap:3px;">
                    ${col.map(cell => {
                      if (cell.empty) {
                        return `<div style="width:13px; height:13px;"></div>`;
                      }
                      const runNames = cell.runs.map(r => `${r.activityName} (${r.distanceKm}km)`).join(' / ');
                      const tip = cell.km > 0 ? `${cell.date}：${cell.km} km — ${runNames}` : `${cell.date}：休息日`;
                      const actId = cell.runs[0]?.activityId || '';
                      return `<div ${actId ? `class="career-open-modal" data-id="${actId}"` : ''} title="${tip}" style="width:13px; height:13px; border-radius:3px; background:${heatmapColors[cell.level]}; ${actId ? 'cursor:pointer;' : ''}"></div>`;
                    }).join('')}
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end; align-items:center; gap:0.35rem; font-size:0.72rem; color:var(--text-muted); margin-top:0.5rem;">
          <span>少</span>
          ${heatmapColors.map(c => `<span style="display:inline-block; width:11px; height:11px; border-radius:2px; background:${c};"></span>`).join('')}
          <span>20km+</span>
        </div>
      </section>

      <!-- 5. 「歷年的這週」時光機對比 -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">⏳ 「歷年的這週」時光機對比</h2>
            <small class="text-muted">以今天（${formatDate(new Date())}）前後一週為基準，回顧歷年同期你的訓練狀態</small>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap:0.85rem;">
          ${timeMachine.map(tm => `
            <div ${tm.topRun ? `class="career-open-modal" data-id="${tm.topRun.activityId}" style="cursor:pointer;` : 'style="'} background:rgba(15,23,42,0.55); border:1px solid var(--border-color); border-radius:10px; padding:0.85rem 1rem;">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
                <strong style="font-size:1rem; color:var(--accent-cyan); font-family:var(--font-mono);">${tm.year} 年</strong>
                <span class="badge badge-ghost" style="font-size:0.72rem;">${tm.runCount} 趟</span>
              </div>
              <div style="font-size:1.25rem; font-weight:800; font-family:var(--font-mono); color:var(--text-primary);">${tm.totalKm} km</div>
              <div style="font-size:0.76rem; color:var(--text-muted); margin-top:0.25rem;">
                均速 ${tm.avgPaceStr} ${tm.avgHr ? `• ${tm.avgHr} bpm` : ''}
              </div>
              <div style="font-size:0.75rem; color:var(--text-secondary); margin-top:0.4rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${tm.topRun ? `🏅 ${tm.topRun.activityName} (${tm.topRun.distanceKm.toFixed(1)}k)` : '本週無訓練紀錄'}
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;

    // 切換年度熱力圖年份
    document.querySelectorAll('#careerHeatmapYearPills .pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const y = parseInt(e.currentTarget.getAttribute('data-year'), 10);
        if (!isNaN(y) && y !== this.careerHeatmapYear) {
          this.careerHeatmapYear = y;
          this.renderCareerView();
        }
      });
    });

    // 點擊任一紀錄 / 獎牌 / 熱力圖綠格開啟分段詳情彈窗
    document.querySelectorAll('.career-open-modal').forEach(el => {
      el.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        if (id) this.openLapSplitsModal(id);
      });
    });
  }

  /**
   * 渲染 Fitness & Freshness (體適能與狀態 PMC) 頁面
   */
  renderFitnessView() {
    const logs = this.data.logs || [];
    const pmc = calculateFitnessFreshness(logs, {
      mode: this.fitnessMode,
      range: this.fitnessRange,
      maxHr: this.runnerProfile.maxHr || 196,
      forecastDays: 10
    });

    const rangeLabels = [
      { key: '3m', label: '過去 3 個月' },
      { key: '6m', label: '過去 6 個月' },
      { key: '1y', label: '過去 1 年' },
      { key: '2y', label: '過去 2 年' },
      { key: 'all', label: '有史以來' }
    ];

    this.dom.pageContent.innerHTML = `
      <!-- 1. 今日 3 大核心體能指標 (仿 Strava Fitness & Freshness) -->
      <section class="grid-stats" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));">
        <div class="stat-card orange">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="stat-label">🟠 體適能 (Fitness / CTL)</span>
            <button type="button" class="pill-btn fitness-toggle-btn ${this.fitnessShow.ctl ? 'active' : ''}" data-line="ctl" style="padding:0.15rem 0.55rem; font-size:0.72rem;">
              ${this.fitnessShow.ctl ? '開啟' : '關閉'}
            </button>
          </div>
          <div class="stat-value" style="color: #f97316;">${pmc.current.ctl.toFixed(1)}</div>
          <div class="stat-sub">42 天指數加權平均負荷（長期體能底子）</div>
        </div>

        <div class="stat-card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="stat-label">⚪ 疲累 (Fatigue / ATL)</span>
            <button type="button" class="pill-btn fitness-toggle-btn ${this.fitnessShow.atl ? 'active' : ''}" data-line="atl" style="padding:0.15rem 0.55rem; font-size:0.72rem;">
              ${this.fitnessShow.atl ? '開啟' : '關閉'}
            </button>
          </div>
          <div class="stat-value" style="color: #cbd5e1;">${pmc.current.atl.toFixed(1)}</div>
          <div class="stat-sub">7 天指數加權平均負荷（近期身體疲勞）</div>
        </div>

        <div class="stat-card lime">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="stat-label">🔵 體態 (Form / TSB)</span>
            <button type="button" class="pill-btn fitness-toggle-btn ${this.fitnessShow.tsb ? 'active' : ''}" data-line="tsb" style="padding:0.15rem 0.55rem; font-size:0.72rem;">
              ${this.fitnessShow.tsb ? '開啟' : '關閉'}
            </button>
          </div>
          <div class="stat-value" style="color: #14b8a6;">${pmc.current.tsb > 0 ? '+' : ''}${pmc.current.tsb.toFixed(1)}</div>
          <div class="stat-sub">
            <span class="badge" style="background:${pmc.current.status.color}22; color:${pmc.current.status.color}; border:1px solid ${pmc.current.status.color}55; font-size:0.7rem;">
              ${pmc.current.status.label}
            </span>
          </div>
        </div>
      </section>

      <!-- 2. 主圖表卡片 -->
      <section class="card" style="margin-bottom: 1.5rem;">
        <div class="card-header" style="flex-wrap:wrap; gap:0.75rem;">
          <div>
            <h2 class="card-title">📈 Fitness & Freshness 體適能與疲勞曲線</h2>
            <small class="text-muted">計算起點：${pmc.startDateStr}（右側虛線為未來 10 天休息恢復預測）</small>
          </div>

          <div style="display:flex; flex-wrap:wrap; gap:0.6rem; align-items:center;">
            <div class="pill-group" id="fitnessModePills" title="切換負荷計算基準">
              <button type="button" class="pill-btn ${this.fitnessMode === 'points' ? 'active' : ''}" data-mode="points">試算表訓練點數</button>
              <button type="button" class="pill-btn ${this.fitnessMode === 'trimp' ? 'active' : ''}" data-mode="trimp">統一心率 TRIMP</button>
            </div>

            <div class="pill-group" id="fitnessRangePills">
              ${rangeLabels.map(r => `
                <button type="button" class="pill-btn ${this.fitnessRange === r.key ? 'active' : ''}" data-range="${r.key}">${r.label}</button>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="chart-container-box" style="height: 360px;">
          <canvas id="fitnessPmcCanvas"></canvas>
        </div>

        <div style="margin-top:0.85rem; padding:0.75rem 1rem; background:rgba(15,23,42,0.55); border:1px solid var(--border-color); border-left:4px solid ${pmc.current.status.color}; border-radius:8px; font-size:0.83rem; color:var(--text-secondary); line-height:1.55;">
          <div><strong>💡 今日狀態判讀：</strong>${pmc.current.status.advice}</div>
          <div style="font-size:0.75rem; color:var(--text-muted); margin-top:0.25rem;">
            📐 公式：<code>體適能(CTL) = 42天指數平均</code> &bull; <code>疲累(ATL) = 7天指數平均</code> &bull; <code>體態(Form) = 體適能 − 疲累</code>（+3～+20 為最佳比賽備戰態）
          </div>
        </div>
      </section>
    `;

    // 綁定線條顯示切換
    document.querySelectorAll('.fitness-toggle-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const line = e.currentTarget.getAttribute('data-line');
        if (line && line in this.fitnessShow) {
          this.fitnessShow[line] = !this.fitnessShow[line];
          this.renderFitnessView();
        }
      });
    });

    // 綁定計算模式切換
    document.querySelectorAll('#fitnessModePills .pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const mode = e.currentTarget.getAttribute('data-mode');
        if (mode && mode !== this.fitnessMode) {
          this.fitnessMode = mode;
          this.renderFitnessView();
        }
      });
    });

    // 綁定時間範圍切換
    document.querySelectorAll('#fitnessRangePills .pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const range = e.currentTarget.getAttribute('data-range');
        if (range && range !== this.fitnessRange) {
          this.fitnessRange = range;
          this.renderFitnessView();
        }
      });
    });

    this.renderFitnessChart(pmc);
  }

  /**
   * 繪製 Fitness & Freshness PMC 複合圖表
   */
  renderFitnessChart(pmc) {
    const canvas = document.getElementById('fitnessPmcCanvas');
    if (!canvas || !window.Chart || !pmc || !pmc.series || pmc.series.length === 0) return;

    if (this.fitnessChartInstance) {
      this.fitnessChartInstance.destroy();
      this.fitnessChartInstance = null;
    }

    const series = pmc.series;
    const labels = series.map(pt => pt.date.slice(5)); // MM-DD
    const maxLoad = Math.max(20, ...series.map(pt => pt.load || 0));

    const datasets = [];

    if (this.fitnessShow.ctl) {
      datasets.push({
        type: 'line',
        label: '體適能 (Fitness)',
        data: series.map(pt => pt.ctl),
        borderColor: '#f97316',
        backgroundColor: 'rgba(249, 115, 22, 0.10)',
        borderWidth: 2.5,
        fill: true,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
        yAxisID: 'y',
        segment: {
          borderDash: ctx => (series[ctx.p1DataIndex]?.isForecast ? [5, 4] : undefined)
        }
      });
    }

    if (this.fitnessShow.atl) {
      datasets.push({
        type: 'line',
        label: '疲累 (Fatigue)',
        data: series.map(pt => pt.atl),
        borderColor: '#94a3b8',
        backgroundColor: 'transparent',
        borderWidth: 1.8,
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
        yAxisID: 'y',
        segment: {
          borderDash: ctx => (series[ctx.p1DataIndex]?.isForecast ? [5, 4] : undefined)
        }
      });
    }

    if (this.fitnessShow.tsb) {
      datasets.push({
        type: 'line',
        label: '體態 (Form)',
        data: series.map(pt => pt.tsb),
        borderColor: '#14b8a6',
        backgroundColor: 'transparent',
        borderWidth: 2,
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
        yAxisID: 'y',
        segment: {
          borderDash: ctx => (series[ctx.p1DataIndex]?.isForecast ? [5, 4] : undefined)
        }
      });
    }

    // 底部每日訓練衝量柱狀圖
    datasets.push({
      type: 'bar',
      label: '訓練衝量 (Load)',
      data: series.map(pt => (pt.load > 0 ? pt.load : null)),
      backgroundColor: 'rgba(148, 163, 184, 0.28)',
      borderRadius: 2,
      barPercentage: 0.8,
      yAxisID: 'yLoad'
    });

    const ctx = canvas.getContext('2d');
    this.fitnessChartInstance = new Chart(ctx, {
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            labels: { color: '#cbd5e1', usePointStyle: true }
          },
          tooltip: {
            callbacks: {
              title: (items) => {
                const idx = items[0]?.dataIndex;
                const pt = series[idx];
                if (!pt) return '';
                return pt.isForecast ? `${pt.date} (未來預測)` : pt.date;
              },
              afterBody: (items) => {
                const idx = items[0]?.dataIndex;
                const pt = series[idx];
                if (!pt || !pt.activities || pt.activities.length === 0) return [];
                return pt.activities.map(a => `🏃 ${a.activityName} (${a.distanceKm.toFixed(1)}k · 衝量 ${a.load})`);
              }
            }
          }
        },
        scales: {
          x: {
            ticks: { color: '#94a3b8', maxTicksLimit: 10 },
            grid: { color: 'rgba(148, 163, 184, 0.08)' }
          },
          y: {
            position: 'left',
            ticks: { color: '#94a3b8' },
            grid: { color: 'rgba(148, 163, 184, 0.1)' }
          },
          yLoad: {
            position: 'right',
            display: false,
            beginAtZero: true,
            suggestedMax: maxLoad * 3.5 // 讓柱狀圖維持在底部 1/3 高度，不遮擋折線
          }
        }
      }
    });
  }

  /**
   * 渲染 VDOT 跑力深度分析頁面 (Task T-07 & T-08)
   */
  renderVdotAnalysisView() {
    const logs = this.data.logs || [];
    const milestones = extractVDOTMilestones(logs, this.data.zonesMeta);

    // 最新測驗/賽事之 VDOT
    const latestEvent = milestones.length > 0 ? milestones[milestones.length - 1] : null;
    const currentVDOT = this.runnerProfile.vdot || (latestEvent ? latestEvent.vdot : 39.0);

    // 歷史最高 VDOT
    const peakVDOT = milestones.reduce((max, m) => Math.max(max, m.vdot), currentVDOT);
    const peakEvent = milestones.find(m => m.vdot === peakVDOT) || latestEvent;

    // 依據目前 VDOT 計算 Jack Daniels 預估成績與訓練配速
    const predictions = getVDOTPredictions(currentVDOT);

    const html = `
      <!-- VDOT 概況指標卡 -->
      <section class="grid-stats">
        <div class="stat-card">
          <div class="stat-label">最新跑力基準 (Latest VDOT)</div>
          <div class="stat-value" style="color: var(--accent-cyan);">${currentVDOT.toFixed(1)}</div>
          <div class="stat-sub">${this.data.zonesMeta?.b1Raw || (latestEvent ? `${latestEvent.date} ${latestEvent.activityName}` : '訓練區間 A1 基準')}</div>
        </div>

        <div class="stat-card lime">
          <div class="stat-label">歷史巔峰跑力 (Peak VDOT)</div>
          <div class="stat-value" style="color: var(--accent-lime);">${peakVDOT.toFixed(1)}</div>
          <div class="stat-sub">${peakEvent ? `${peakEvent.date} ${peakEvent.activityName} (${peakEvent.finishTimeStr})` : '-'}</div>
        </div>

        <div class="stat-card orange">
          <div class="stat-label">下一階段決戰目標 (Target VDOT)</div>
          <div class="stat-value" style="color: var(--accent-orange);">${(Math.floor(currentVDOT) + 1).toFixed(1)}+</div>
          <div class="stat-sub">目標: ${detectTargetMilestone(this.data.schedule || [], logs).targetName.replace(/^🎯\s*/, '')}</div>
        </div>

        <div class="stat-card purple">
          <div class="stat-label">跑力有效賽事紀錄</div>
          <div class="stat-value" style="color: var(--accent-purple);">${milestones.length} <small style="font-size:1rem;color:var(--text-muted)">場</small></div>
          <div class="stat-sub">涵蓋 2020~2026 馬拉松與測驗</div>
        </div>
      </section>

      <!-- VDOT 歷史推移折線圖 (Chart.js T-08) -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>
              VDOT 跑力歷史推移趨勢 (2020 ~ 2026)
            </h2>
            <small class="text-muted">自動自所有 RACE (比賽) 與 TEST (測驗) 依 Jack Daniels 公式即時運算</small>
          </div>
          <div class="status-chip" style="background: rgba(0,242,254,0.1); border-color: rgba(0,242,254,0.3);">
            <span class="status-dot status-live"></span>
            <span>Jack Daniels Formula</span>
          </div>
        </div>

        <div class="chart-container-box">
          <canvas id="vdotTrendCanvas"></canvas>
        </div>
      </section>

      <!-- Jack Daniels 預估完賽時間卡片 (4 大賽事) -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
              基於當前 VDOT ${currentVDOT.toFixed(1)} 之標準賽事實力推估
            </h2>
            <small class="text-muted">由 Jack Daniels 配速回歸模型反推完賽時間與巡航均速</small>
          </div>
        </div>

        <div class="prediction-grid">
          ${predictions.racePredictions.map(p => `
            <div class="prediction-card">
              <div class="prediction-event">${p.event}</div>
              <div class="prediction-time">${p.finishTime}</div>
              <div class="prediction-pace">預估均速：${p.avgPace}</div>
            </div>
          `).join('')}
        </div>
      </section>

      <!-- 天氣／體感配速修正模擬器 (Task T-WX-04) -->
      <section class="card" id="vdotWeatherSimCard" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <span>🌡️ 天氣／體感配速修正模擬器</span>
            </h2>
            <small class="text-muted">模擬台灣濕熱氣候對配速的影響：支援「跑後換算等效涼爽配速」與「練前高溫降速規劃」</small>
          </div>
          <div class="pill-group" id="wxSimModeGroup">
            <button type="button" class="pill-btn active" data-mode="post">跑後等效換算</button>
            <button type="button" class="pill-btn" data-mode="pre">練前降速規劃</button>
          </div>
        </div>

        <div id="wxSimBody"></div>
      </section>

      <!-- Jack Daniels 5 大強度建議配速表 -->
      <section class="card" style="margin-bottom: 1.75rem;">
        <div class="card-header">
          <h2 class="card-title">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
            當前 VDOT ${currentVDOT.toFixed(1)} 建議訓練區間配速表
          </h2>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>強度區間</th>
                <th>建議配速 (min/km)</th>
                <th>核心訓練生理目的</th>
              </tr>
            </thead>
            <tbody>
              ${predictions.trainingPaces.map(tp => `
                <tr>
                  <td><strong>${tp.zone}</strong></td>
                  <td><code style="color: var(--accent-cyan); font-weight:700; font-size:1rem;">${tp.paceStr}</code></td>
                  <td>${tp.purpose}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <!-- 跑力歷史里程碑明細表 -->
      <section class="card">
        <div class="card-header">
          <h2 class="card-title">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
            VDOT 跑力里程碑明細表 (${milestones.length} 場)
          </h2>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>賽事/測驗名稱</th>
                <th>類型</th>
                <th>距離 (km)</th>
                <th>完賽時間</th>
                <th>計算 VDOT</th>
                <th>等級評價</th>
              </tr>
            </thead>
            <tbody>
              ${milestones.slice().reverse().map(m => {
                const badge = m.workoutType === 'TEST' ? 'badge-test' : 'badge-race';
                return `
                  <tr>
                    <td><code>${m.date}</code></td>
                    <td><strong>${m.activityName}</strong></td>
                    <td><span class="badge ${badge}">${m.workoutType}</span></td>
                    <td style="color: var(--accent-cyan); font-weight:700;">${m.distanceKm.toFixed(2)} km</td>
                    <td><code>${m.finishTimeStr}</code></td>
                    <td><strong style="color: var(--accent-orange); font-size:1.1rem;">${m.vdot.toFixed(1)}</strong></td>
                    <td>${m.vdot >= 39 ? '🔥 菁英高點' : m.vdot >= 36 ? '⭐ 目前水準' : '🌱 成長積累'}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;

    this.dom.pageContent.innerHTML = html;

    // 渲染 Chart.js 歷史趨勢圖
    this.renderFullVdotChart(milestones);

    // 初始化 VDOT 頁面天氣配速修正模擬器 (Task T-WX-04)
    this._initVdotWeatherSimulator(predictions);
  }

  /**
   * 初始化 VDOT 頁面獨立天氣／體感配速修正模擬器
   */
  _initVdotWeatherSimulator(predictions) {
    const bodyEl = document.getElementById('wxSimBody');
    const modeGroup = document.getElementById('wxSimModeGroup');
    if (!bodyEl || !modeGroup) return;

    const ePace = predictions?.trainingPaces?.find(p => p.zone.includes('E'));
    let simMode = 'post'; // 'post' | 'pre'
    let paceStr = ePace ? ePace.paceStr.replace(/\/km.*/, '').split('–')[0].trim() : '6:30';
    let tempC = 30.0;
    let humidityPct = 80;

    const presets = [
      { label: '🍃 涼爽冬晨 (15°C / 70%)', t: 15, h: 70 },
      { label: '🌤️ 春秋微暖 (22°C / 75%)', t: 22, h: 75 },
      { label: '☀️ 台灣夏夜 (29°C / 85%)', t: 29, h: 85 },
      { label: '🔥 盛夏午後 (34°C / 80%)', t: 34, h: 80 }
    ];

    const renderSim = () => {
      const paceSec = parsePace(paceStr);
      const adj = calcWeatherAdjustment(paceSec, tempC, humidityPct);
      const isPost = simMode === 'post';
      const resultPace = isPost ? adj.coolPaceStr : adj.hotTargetPaceStr;
      const resultLabel = isPost ? '等效 15°C 涼爽配速' : '建議實際執行配速 (降速保護)';
      const deltaNote = adj.penaltyPct > 0
        ? (isPost ? `比實跑快 ${adj.savedSecPerKm} 秒/km` : `比標準配速放慢 +${adj.penaltyPct}%`)
        : '氣候舒適，照標準配速跑即可';

      bodyEl.innerHTML = `
        <div style="display:flex; flex-wrap:wrap; gap:0.45rem; margin-bottom:1rem;">
          ${presets.map((p, idx) => `
            <button type="button" class="btn btn-outline btn-sm wx-sim-preset" data-idx="${idx}" style="font-size:0.76rem; padding:0.28rem 0.6rem;">
              ${p.label}
            </button>
          `).join('')}
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:1rem; align-items:end; margin-bottom:1.1rem;">
          <div>
            <label for="wxSimPaceInput" style="display:block; font-size:0.8rem; color:var(--text-secondary); margin-bottom:0.35rem;">
              ${isPost ? '⏱️ 實跑平均配速 (MM:SS)' : '🎯 課表目標配速 (MM:SS)'}
            </label>
            <input type="text" id="wxSimPaceInput" class="form-control" value="${paceStr}" placeholder="例如 6:30" style="font-family:var(--font-mono); font-weight:700;">
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; font-size:0.8rem; margin-bottom:0.35rem;">
              <label for="wxSimTempRange" style="color:var(--text-secondary);">🌡️ 氣溫 (°C)</label>
              <strong id="wxSimTempVal" style="color:var(--accent-orange); font-family:var(--font-mono);">${tempC.toFixed(1)} °C</strong>
            </div>
            <input type="range" id="wxSimTempRange" min="5" max="40" step="0.5" value="${tempC}" style="width:100%; accent-color:var(--accent-orange); cursor:pointer;">
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; font-size:0.8rem; margin-bottom:0.35rem;">
              <label for="wxSimHumRange" style="color:var(--text-secondary);">💧 相對濕度 (%)</label>
              <strong id="wxSimHumVal" style="color:var(--accent-cyan); font-family:var(--font-mono);">${humidityPct} %</strong>
            </div>
            <input type="range" id="wxSimHumRange" min="25" max="100" step="1" value="${humidityPct}" style="width:100%; accent-color:var(--accent-cyan); cursor:pointer;">
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap:0.85rem; background:rgba(15,23,42,0.55); border:1px solid var(--border-color); border-radius:12px; padding:1rem;">
          <div>
            <div style="font-size:0.75rem; color:var(--text-muted);">${resultLabel}</div>
            <div id="wxSimResultPace" style="font-size:1.55rem; font-weight:800; font-family:var(--font-mono); color:var(--accent-cyan);">${resultPace}</div>
            <div id="wxSimDeltaNote" style="font-size:0.75rem; color:var(--accent-lime);">${deltaNote}</div>
          </div>
          <div>
            <div style="font-size:0.75rem; color:var(--text-muted);">體感熱壓力等級</div>
            <div id="wxSimStressBadge" style="font-size:1.1rem; font-weight:700; color:${adj.stress.color}; margin:0.2rem 0;">
              ${adj.stress.icon} ${adj.stress.label}
            </div>
            <div id="wxSimDewPoint" style="font-size:0.75rem; color:var(--text-muted);">露點溫度 ${adj.dewPointC}°C &bull; 掉速係數 +${adj.penaltyPct}%</div>
          </div>
          <div style="display:flex; align-items:center; font-size:0.8rem; color:var(--text-secondary); line-height:1.5;">
            <span id="wxSimAdvice">💡 ${adj.stress.advice}</span>
          </div>
        </div>
      `;

      const paceInput = document.getElementById('wxSimPaceInput');
      const tempRange = document.getElementById('wxSimTempRange');
      const humRange = document.getElementById('wxSimHumRange');

      const updateNumbersOnly = () => {
        const pSec = parsePace(paceStr);
        const a = calcWeatherAdjustment(pSec, tempC, humidityPct);
        const post = simMode === 'post';
        const resEl = document.getElementById('wxSimResultPace');
        const noteEl = document.getElementById('wxSimDeltaNote');
        const stressEl = document.getElementById('wxSimStressBadge');
        const dewEl = document.getElementById('wxSimDewPoint');
        const adviceEl = document.getElementById('wxSimAdvice');
        const tVal = document.getElementById('wxSimTempVal');
        const hVal = document.getElementById('wxSimHumVal');

        if (tVal) tVal.textContent = `${tempC.toFixed(1)} °C`;
        if (hVal) hVal.textContent = `${humidityPct} %`;
        if (resEl) resEl.textContent = post ? a.coolPaceStr : a.hotTargetPaceStr;
        if (noteEl) {
          noteEl.textContent = a.penaltyPct > 0
            ? (post ? `比實跑快 ${a.savedSecPerKm} 秒/km` : `比標準配速放慢 +${a.penaltyPct}%`)
            : '氣候舒適，照標準配速跑即可';
        }
        if (stressEl) {
          stressEl.style.color = a.stress.color;
          stressEl.textContent = `${a.stress.icon} ${a.stress.label}`;
        }
        if (dewEl) dewEl.textContent = `露點溫度 ${a.dewPointC}°C • 掉速係數 +${a.penaltyPct}%`;
        if (adviceEl) adviceEl.textContent = `💡 ${a.stress.advice}`;
      };

      if (paceInput) {
        paceInput.addEventListener('input', (e) => {
          paceStr = e.target.value;
          updateNumbersOnly();
        });
      }
      if (tempRange) {
        tempRange.addEventListener('input', (e) => {
          tempC = parseFloat(e.target.value);
          updateNumbersOnly();
        });
      }
      if (humRange) {
        humRange.addEventListener('input', (e) => {
          humidityPct = parseInt(e.target.value, 10);
          updateNumbersOnly();
        });
      }

      document.querySelectorAll('.wx-sim-preset').forEach(btn => {
        btn.addEventListener('click', (e) => {
          const p = presets[parseInt(e.currentTarget.getAttribute('data-idx'), 10)];
          if (!p) return;
          tempC = p.t;
          humidityPct = p.h;
          renderSim();
        });
      });
    };

    modeGroup.querySelectorAll('.pill-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const mode = e.currentTarget.getAttribute('data-mode');
        if (!mode || mode === simMode) return;
        simMode = mode;
        modeGroup.querySelectorAll('.pill-btn').forEach(b => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        renderSim();
      });
    });

    renderSim();
  }

  /**
   * 繪製完整 VDOT 折線趨勢圖 (Chart.js T-08)
   */
  renderFullVdotChart(milestones = []) {
    const canvas = document.getElementById('vdotTrendCanvas');
    if (!canvas || !window.Chart) return;

    if (this.fullVdotChartInstance) {
      this.fullVdotChartInstance.destroy();
      this.fullVdotChartInstance = null;
    }

    const ctx = canvas.getContext('2d');
    const labels = milestones.map(m => `${m.date.slice(5)} (${m.activityName.slice(0, 6)})`);
    const dataValues = milestones.map(m => m.vdot);

    this.fullVdotChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'VDOT 跑力值',
          data: dataValues,
          borderColor: '#00F2FE',
          backgroundColor: (context) => {
            const chart = context.chart;
            const { ctx, chartArea } = chart;
            if (!chartArea) return null;
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            gradient.addColorStop(0, 'rgba(0, 242, 254, 0.35)');
            gradient.addColorStop(1, 'rgba(0, 242, 254, 0.0)');
            return gradient;
          },
          borderWidth: 3,
          fill: true,
          tension: 0.3,
          pointRadius: 6,
          pointHoverRadius: 9,
          pointBackgroundColor: '#0A0E17',
          pointBorderColor: '#00F2FE',
          pointBorderWidth: 2.5
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            borderColor: 'rgba(0, 242, 254, 0.3)',
            borderWidth: 1,
            padding: 12,
            callbacks: {
              title: (items) => {
                const idx = items[0].dataIndex;
                const m = milestones[idx];
                return `${m.date} - ${m.activityName}`;
              },
              label: (context) => {
                const m = milestones[context.dataIndex];
                return [
                  `VDOT 跑力: ${m.vdot.toFixed(1)}`,
                  `距離: ${m.distanceKm} km`,
                  `完賽時間: ${m.finishTimeStr}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: { color: '#94A3B8', font: { family: 'Inter', size: 11 } }
          },
          y: {
            min: 24,
            max: 42,
            grid: { color: 'rgba(255, 255, 255, 0.06)' },
            ticks: {
              color: '#94A3B8',
              stepSize: 4,
              font: { family: 'JetBrains Mono', size: 11 }
            }
          }
        }
      }
    });
  }

  /**
   * 繪製儀表板首頁迷你 VDOT 折線圖
   */
  renderDashVdotChart(milestones = []) {
    const canvas = document.getElementById('dashVdotCanvas');
    if (!canvas || !window.Chart) return;

    if (this.dashVdotChartInstance) {
      this.dashVdotChartInstance.destroy();
      this.dashVdotChartInstance = null;
    }

    const ctx = canvas.getContext('2d');
    const labels = milestones.map(m => m.date.slice(2, 7));
    const dataValues = milestones.map(m => m.vdot);

    this.dashVdotChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'VDOT',
          data: dataValues,
          borderColor: '#00F2FE',
          backgroundColor: (context) => {
            const chart = context.chart;
            const { ctx, chartArea } = chart;
            if (!chartArea) return null;
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            gradient.addColorStop(0, 'rgba(0, 242, 254, 0.25)');
            gradient.addColorStop(1, 'rgba(0, 242, 254, 0.0)');
            return gradient;
          },
          borderWidth: 2.2,
          fill: true,
          tension: 0.35,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBackgroundColor: '#0A0E17',
          pointBorderColor: '#00F2FE',
          pointBorderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            callbacks: {
              title: (items) => milestones[items[0].dataIndex]?.activityName || '',
              label: (context) => `VDOT: ${context.parsed.y} (${milestones[context.dataIndex]?.date})`
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: '#64748B', font: { size: 10 } }
          },
          y: {
            min: 24,
            max: 42,
            grid: { color: 'rgba(255, 255, 255, 0.04)' },
            ticks: { color: '#64748B', stepSize: 6, font: { size: 10 } }
          }
        }
      }
    });
  }

  /**
   * 繪製首頁心率強度區間迷你環形圖 (Task T-09)
   */
  renderDashHrChart(hrStats) {
    const canvas = document.getElementById('dashHrCanvas');
    const legendEl = document.getElementById('dashHrLegend');
    if (!canvas || !window.Chart) return;

    if (this.dashHrChartInstance) {
      this.dashHrChartInstance.destroy();
      this.dashHrChartInstance = null;
    }

    const labels = hrStats.breakdown.map(b => b.shortName);
    const dataValues = hrStats.breakdown.map(b => b.km);
    const bgColors = hrStats.breakdown.map(b => b.color);

    const ctx = canvas.getContext('2d');
    this.dashHrChartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data: dataValues,
          backgroundColor: bgColors,
          borderColor: '#101624',
          borderWidth: 2.5,
          hoverOffset: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            callbacks: {
              label: (context) => {
                const item = hrStats.breakdown[context.dataIndex];
                return `${item.label}: ${item.km} km (${item.percent}%)`;
              }
            }
          }
        }
      }
    });

    // 渲染右側精緻圖例與佔比
    if (legendEl) {
      legendEl.innerHTML = `
        <div style="margin-bottom: 0.35rem;">
          <span class="zone-highlight-pill">
            🎯 Zone 2 有氧基底 ${hrStats.breakdown[1]?.percent || 68}%
          </span>
        </div>
        ${hrStats.breakdown.map(b => `
          <div class="zone-legend-row">
            <div class="zone-legend-tag">
              <span class="zone-color-dot" style="background: ${b.color};"></span>
              <span>${b.shortName}</span>
            </div>
            <span class="zone-legend-val">${b.percent}% <small style="color:var(--text-muted);font-weight:400;">(${b.km}k)</small></span>
          </div>
        `).join('')}
      `;
    }
  }

  /**
   * 繪製儀表板「本月 vs 上月」累積跑量對比折線圖 (Strava 風格：桃紅線 vs 深灰線)
   * @param {object} comp
   */
  renderDashMonthlyCompChart(comp) {
    const canvas = document.getElementById('dashMonthlyCompCanvas');
    if (!canvas || !window.Chart || !comp) return;

    if (this.dashMonthlyCompChartInstance) {
      this.dashMonthlyCompChartInstance.destroy();
      this.dashMonthlyCompChartInstance = null;
    }

    const ctx = canvas.getContext('2d');
    this.dashMonthlyCompChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: comp.labels,
        datasets: [
          {
            label: `本月 (${comp.currMonthLabel})`,
            data: comp.currCumulative,
            borderColor: '#ec4899',
            backgroundColor: (context) => {
              const { ctx: c, chartArea } = context.chart;
              if (!chartArea) return 'rgba(236, 72, 153, 0.15)';
              const grad = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
              grad.addColorStop(0, 'rgba(236, 72, 153, 0.30)');
              grad.addColorStop(1, 'rgba(236, 72, 153, 0.0)');
              return grad;
            },
            borderWidth: 3,
            fill: true,
            tension: 0.2,
            spanGaps: false,
            pointRadius: (context) => (context.dataIndex === comp.todayDay - 1 ? 5 : 0),
            pointHoverRadius: 5,
            pointBackgroundColor: '#ec4899',
            pointBorderColor: '#ffffff',
            pointBorderWidth: 1.5
          },
          {
            label: `上月 (${comp.prevMonthLabel})`,
            data: comp.prevCumulative,
            borderColor: '#94a3b8',
            backgroundColor: 'rgba(148, 163, 184, 0.08)',
            borderWidth: 2,
            borderDash: [4, 3],
            fill: true,
            tension: 0.2,
            pointRadius: 0,
            pointHoverRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            labels: { color: '#cbd5e1', usePointStyle: true }
          },
          tooltip: {
            callbacks: {
              label: (context) => {
                if (context.parsed.y === null) return null;
                return `${context.dataset.label}: ${context.parsed.y} km`;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: { color: '#94a3b8', maxTicksLimit: 11 },
            grid: { color: 'rgba(148, 163, 184, 0.08)' }
          },
          y: {
            beginAtZero: true,
            ticks: { color: '#94a3b8', callback: v => `${v} km` },
            grid: { color: 'rgba(148, 163, 184, 0.1)' }
          }
        }
      }
    });
  }

  /**
   * 繪製儀表板週訓練量推移堆疊柱狀圖 (Task T-10)
   * 支援 7 大強度分色堆疊與訓練時數折線
   * @param {object} weeklyData 
   */
  renderDashWeeklyChart(weeklyData) {
    const canvas = document.getElementById('dashWeeklyVolumeCanvas');
    if (!canvas || !window.Chart) return;

    if (this.dashWeeklyChartInstance) {
      this.dashWeeklyChartInstance.destroy();
      this.dashWeeklyChartInstance = null;
    }

    const weeks = weeklyData.weeks || [];
    const labels = weeks.map(w => w.label);

    // 7 大訓練強度堆疊柱狀圖設定
    const typesOrder = ['EASY', 'MARATHON', 'THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE', 'TEST'];
    const datasets = typesOrder.map(typeKey => {
      const config = WORKOUT_TYPE_CONFIG[typeKey];
      return {
        type: 'bar',
        label: config.shortLabel || config.label,
        data: weeks.map(w => w.byType ? (w.byType[typeKey] || 0) : 0),
        backgroundColor: config.color,
        borderRadius: 2,
        stack: 'weeklyVolume',
        yAxisID: 'y'
      };
    });

    // 次座標軸 (右側)：訓練時數趨勢線
    datasets.push({
      type: 'line',
      label: '訓練時數 (h)',
      data: weeks.map(w => w.totalDurationHours || 0),
      borderColor: '#F8FAFC',
      backgroundColor: 'rgba(255, 255, 255, 0.15)',
      borderWidth: 2,
      borderDash: [4, 4],
      pointRadius: 3,
      pointHoverRadius: 6,
      pointBackgroundColor: '#00F2FE',
      pointBorderColor: '#0A0E17',
      pointBorderWidth: 1.5,
      tension: 0.3,
      yAxisID: 'y1'
    });

    const ctx = canvas.getContext('2d');
    this.dashWeeklyChartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              color: '#94A3B8',
              boxWidth: 10,
              padding: 8,
              font: { family: 'Inter', size: 11 }
            }
          },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            borderColor: 'rgba(0, 242, 254, 0.3)',
            borderWidth: 1,
            padding: 10,
            callbacks: {
              footer: (items) => {
                if (!items || items.length === 0) return '';
                const idx = items[0].dataIndex;
                const w = weeks[idx];
                if (!w) return '';
                return `\n週總里程: ${w.totalDistance} km (${w.activityCount} 趟)\n有氧: ${w.aerobicDistance} km | 質量: ${w.qualityDistance} km`;
              }
            }
          }
        },
        scales: {
          x: {
            stacked: true,
            grid: { color: 'rgba(255, 255, 255, 0.04)' },
            ticks: {
              color: '#94A3B8',
              font: { family: 'Inter', size: 10 },
              maxRotation: 45
            }
          },
          y: {
            stacked: true,
            position: 'left',
            title: {
              display: true,
              text: '跑量 (km)',
              color: '#94A3B8',
              font: { size: 11 }
            },
            grid: { color: 'rgba(255, 255, 255, 0.06)' },
            ticks: { color: '#94A3B8' }
          },
          y1: {
            position: 'right',
            title: {
              display: true,
              text: '時數 (h)',
              color: '#94A3B8',
              font: { size: 11 }
            },
            grid: { drawOnChartArea: false },
            ticks: { color: '#94A3B8' },
            min: 0
          }
        }
      }
    });
  }

  /**
   * 繪製彈窗每公里分段配速與心率雙軸折線圖 (Task T-11)
   * 支援 Y 軸配速反轉 (快在上方) 與心率門檻警示標記
   * @param {Array<object>} splits 
   */
  renderModalSplitsChart(splits = []) {
    const canvas = document.getElementById('modalSplitsCanvas');
    if (!canvas || !window.Chart || splits.length === 0) return;

    if (this.modalSplitsChartInstance) {
      this.modalSplitsChartInstance.destroy();
      this.modalSplitsChartInstance = null;
    }

    const labels = splits.map(s => `${s.lap}k`);
    const paceSeconds = splits.map(s => s.paceSec);
    const heartRates = splits.map(s => s.hr);

    const minPace = Math.min(...paceSeconds);
    const maxPace = Math.max(...paceSeconds);
    const validHrs = heartRates.filter(h => h > 0);
    const minHr = validHrs.length > 0 ? Math.min(...validHrs) : 120;
    const maxHr = validHrs.length > 0 ? Math.max(...validHrs) : 180;

    const ctx = canvas.getContext('2d');
    
    // 配速面積微光漸層
    const paceGradient = ctx.createLinearGradient(0, 0, 0, 240);
    paceGradient.addColorStop(0, 'rgba(0, 242, 254, 0.28)');
    paceGradient.addColorStop(1, 'rgba(0, 242, 254, 0.0)');

    this.modalSplitsChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: '每公里配速 (Pace)',
            data: paceSeconds,
            borderColor: '#00F2FE',
            backgroundColor: paceGradient,
            fill: true,
            tension: 0.32,
            borderWidth: 2.6,
            pointRadius: 4.5,
            pointHoverRadius: 7.5,
            pointBackgroundColor: '#0A0E17',
            pointBorderColor: '#00F2FE',
            pointBorderWidth: 2,
            yAxisID: 'y'
          },
          {
            label: '平均心率 (HR)',
            data: heartRates,
            borderColor: '#FF6B4A',
            backgroundColor: 'transparent',
            borderWidth: 2.2,
            borderDash: [3, 3],
            tension: 0.32,
            pointRadius: 4,
            pointHoverRadius: 7,
            pointBackgroundColor: (context) => {
              const hr = heartRates[context.dataIndex];
              return hr >= this.runnerProfile.lthr ? '#EF4444' : '#FF6B4A';
            },
            pointBorderColor: '#0A0E17',
            pointBorderWidth: 1.5,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              color: '#94A3B8',
              boxWidth: 12,
              padding: 10,
              font: { family: 'Inter', size: 11 }
            }
          },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            borderColor: 'rgba(0, 242, 254, 0.3)',
            borderWidth: 1,
            padding: 10,
            callbacks: {
              title: (items) => {
                if (!items || items.length === 0) return '';
                const idx = items[0].dataIndex;
                const s = splits[idx];
                return `第 ${s.lap} 公里 (${s.paceZone ? s.paceZone.label : 'E 輕鬆'})`;
              },
              label: (context) => {
                const idx = context.dataIndex;
                const s = splits[idx];
                if (context.datasetIndex === 0) {
                  return `配速: ${s.pace}/km (${s.paceSec} 秒/km)`;
                } else {
                  const isHigh = s.hr >= this.runnerProfile.lthr;
                  return `心率: ${s.hr > 0 ? s.hr + ' bpm' : '-'} ${isHigh ? '(≥ LTHR 臨界)' : ''}`;
                }
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255, 255, 255, 0.04)' },
            ticks: {
              color: '#94A3B8',
              font: { family: 'Inter', size: 10 },
              maxRotation: 0
            }
          },
          y: {
            type: 'linear',
            position: 'left',
            reverse: true, // 核心重點：配速越快（秒數越小）在上方
            title: {
              display: true,
              text: '配速 (min/km)',
              color: '#00F2FE',
              font: { size: 11, weight: 'bold' }
            },
            grid: { color: 'rgba(0, 242, 254, 0.08)' },
            ticks: {
              color: '#00F2FE',
              callback: (val) => {
                const m = Math.floor(val / 60);
                const s = Math.round(val % 60);
                return `${m}:${String(s).padStart(2, '0')}`;
              }
            },
            min: Math.max(150, minPace - 15),
            max: maxPace + 15
          },
          y1: {
            type: 'linear',
            position: 'right',
            title: {
              display: true,
              text: '心率 (bpm)',
              color: '#FF6B4A',
              font: { size: 11, weight: 'bold' }
            },
            grid: { drawOnChartArea: false },
            ticks: { color: '#FF6B4A' },
            min: Math.max(80, minHr - 10),
            max: maxHr + 10
          }
        }
      }
    });
  }

  /**
   * 繪製心率區間專頁圖表 (上個月 vs 這個月圓餅圖 + 全年長條圖)
   */
  renderFullZonesCharts(hrStatsYear, hrStatsPrev, hrStatsCurr) {
    if (!window.Chart) return;

    // 1. 上個月圓餅圖
    this._renderMonthDoughnut('zonesPrevMonthCanvas', hrStatsPrev, 'prevMonthHrChartInstance');

    // 2. 這個月圓餅圖
    this._renderMonthDoughnut('zonesCurrMonthCanvas', hrStatsCurr, 'currMonthHrChartInstance');

    // 3. 2026 年度累積跑量長條圖 (Bar Chart)
    const barCanvas = document.getElementById('zonesBarCanvas');
    if (barCanvas) {
      if (this.fullHrBarChartInstance) {
        this.fullHrBarChartInstance.destroy();
        this.fullHrBarChartInstance = null;
      }
      const ctxBar = barCanvas.getContext('2d');
      this.fullHrBarChartInstance = new Chart(ctxBar, {
        type: 'bar',
        data: {
          labels: hrStatsYear.breakdown.map(b => b.shortName),
          datasets: [{
            label: '2026 累積跑量 (km)',
            data: hrStatsYear.breakdown.map(b => b.km),
            backgroundColor: hrStatsYear.breakdown.map(b => b.color),
            borderRadius: 6,
            borderSkipped: false
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(16, 22, 36, 0.95)',
              titleColor: '#00F2FE',
              bodyColor: '#F1F5F9',
              callbacks: {
                label: (context) => {
                  const b = hrStatsYear.breakdown[context.dataIndex];
                  return [
                    `2026 跑量: ${b.km} km (${b.percent}%)`,
                    `心率範圍: ${b.hrRange}`,
                    `核心目的: ${b.purpose}`
                  ];
                }
              }
            }
          },
          scales: {
            x: {
              grid: { color: 'rgba(255, 255, 255, 0.05)' },
              ticks: { color: '#94A3B8', font: { family: 'Inter', size: 11 } }
            },
            y: {
              grid: { color: 'rgba(255, 255, 255, 0.06)' },
              ticks: { color: '#94A3B8', font: { family: 'JetBrains Mono', size: 11 } }
            }
          }
        }
      });
    }
  }

  /**
   * 繪製單月份圓餅/環形圖輔助函式
   */
  _renderMonthDoughnut(canvasId, stats, instanceProp) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !stats) return;

    if (this[instanceProp]) {
      this[instanceProp].destroy();
      this[instanceProp] = null;
    }

    const ctx = canvas.getContext('2d');
    const isMobile = window.innerWidth <= 640;
    this[instanceProp] = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: stats.breakdown.map(b => `${b.shortName} (${b.percent}%)`),
        datasets: [{
          data: stats.breakdown.map(b => b.km),
          backgroundColor: stats.breakdown.map(b => b.color),
          borderColor: '#101624',
          borderWidth: 2.5,
          hoverOffset: 5
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: isMobile ? '50%' : '58%',
        plugins: {
          legend: {
            position: isMobile ? 'bottom' : 'right',
            labels: {
              color: '#94A3B8',
              boxWidth: 10,
              padding: isMobile ? 6 : 8,
              font: { family: 'Inter', size: isMobile ? 10 : 11 }
            }
          },
          tooltip: {
            backgroundColor: 'rgba(16, 22, 36, 0.95)',
            titleColor: '#00F2FE',
            bodyColor: '#F1F5F9',
            callbacks: {
              label: (context) => {
                const b = stats.breakdown[context.dataIndex];
                return `${b.label}: ${b.km} km (${b.percent}%) - ${b.hrRange}`;
              }
            }
          }
        }
      }
    });
  }

  updateStatusBadge(status, syncDate = null) {
    if (!this.dom.dataSourceStatus) return;

    let dotClass = 'status-loading';
    let text = '連線中...';

    switch (status) {
      case DataSourceStatus.LIVE:
        dotClass = 'status-live';
        text = 'Google Sheets (即時連線)';
        break;
      case DataSourceStatus.CACHED:
        dotClass = 'status-cached';
        text = '本地快取 (1h 內有效)';
        break;
      case DataSourceStatus.MOCK:
        dotClass = 'status-mock';
        text = 'Mock Data (模擬模式)';
        break;
      case DataSourceStatus.ERROR:
        dotClass = 'status-error';
        text = '連線異常';
        break;
    }

    this.dom.dataSourceStatus.innerHTML = `
      <span class="status-dot ${dotClass}"></span>
      <span class="status-label">${text}</span>
    `;
  }

  /**
   * 全域 Toast 輕量互動回饋機制 (Task T-EXT-07)
   * 將原生的瀏覽器 Alert 替換為懸浮平滑的 Toast 動畫通知組件，支援 Success / Info / Warning / Danger 類型與自動倒數關閉
   * @param {string} message 提示訊息或 HTML 字串
   * @param {'success' | 'info' | 'warning' | 'danger' | 'error'} type 通知類型
   * @param {number} duration 持續秒數 (毫秒，預設 4200ms，0 為不自動關閉)
   */
  showToast(message, type = 'info', duration = 4200) {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const safeType = type === 'error' ? 'danger' : type;
    toast.className = `toast-item toast-${safeType}`;

    const icons = {
      success: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
      info: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`,
      warning: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
      danger: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`
    };

    const titles = {
      success: '執行成功',
      info: '系統提示',
      warning: '注意提醒',
      danger: '連線或處理異常'
    };

    const iconHtml = icons[safeType] || icons.info;
    const titleText = titles[safeType] || '系統通知';

    toast.innerHTML = `
      <div class="toast-icon">${iconHtml}</div>
      <div class="toast-content">
        <div class="toast-title">${titleText}</div>
        <div class="toast-message">${message}</div>
      </div>
      <button class="toast-close" title="關閉通知" aria-label="關閉">&times;</button>
      ${duration > 0 ? `<div class="toast-progress" style="animation-duration: ${duration}ms;"></div>` : ''}
    `;

    container.appendChild(toast);

    // 平滑進入動畫
    requestAnimationFrame(() => {
      toast.classList.add('toast-show');
    });

    let dismissTimer = null;
    let isDismissed = false;

    const dismiss = () => {
      if (isDismissed) return;
      isDismissed = true;
      if (dismissTimer) clearTimeout(dismissTimer);
      toast.classList.remove('toast-show');
      toast.classList.add('toast-hide');
      setTimeout(() => {
        toast.remove();
      }, 350);
    };

    // 關閉按鈕點擊
    const closeBtn = toast.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        dismiss();
      });
    }

    // 自動關閉定時器
    if (duration > 0) {
      dismissTimer = setTimeout(dismiss, duration);

      // 滑鼠懸停暫停倒數
      toast.addEventListener('mouseenter', () => {
        if (dismissTimer) clearTimeout(dismissTimer);
      });
      toast.addEventListener('mouseleave', () => {
        if (!isDismissed) {
          dismissTimer = setTimeout(dismiss, 1200);
        }
      });
    }

    return toast;
  }

  /**
   * 向後相容 showAlert 呼叫，全面升級為懸浮 Toast
   */
  showAlert(message, type = 'info', duration = 4500) {
    return this.showToast(message, type, duration);
  }

  clearAlert() {
    const container = document.getElementById('toastContainer');
    if (container) {
      container.querySelectorAll('.toast-item').forEach(item => {
        item.classList.remove('toast-show');
        item.classList.add('toast-hide');
        setTimeout(() => item.remove(), 350);
      });
    }
    if (this.dom.systemAlertContainer) {
      this.dom.systemAlertContainer.innerHTML = '';
    }
  }

  renderLoadingState(isLoading) {
    if (isLoading) {
      if (!this.data.logs || this.data.logs.length === 0) {
        if (this.dom.pageContent) {
          this.dom.pageContent.innerHTML = `
            <div class="content-loader-wrapper">
              <div class="spinner-pulse"></div>
              <div class="loading-text">載入跑步訓練分析資料中...</div>
              <div class="loading-subtext">Google Sheets: 訓練日誌、心率區間、課表</div>
            </div>
          `;
        }
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new AppController();
  app.init();
});
