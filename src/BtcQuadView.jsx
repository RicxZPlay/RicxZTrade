import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineStyle,
  LineSeries,
} from "lightweight-charts";
import { ArrowDown, ArrowUp, Maximize2, MousePointer2, Ruler, Slash, SquareDashed, Trash2, X } from "lucide-react";
import Rectangle from "./Rectangle";
import { borderDistance, rectangleEvents } from "./rectangleTool";
import {
  BTC_QUAD_CHARTS,
  BTC_QUAD_EMA_PERIOD,
  BTC_QUAD_VWMA_PERIOD,
  calculateEMA,
  buildSocketUrl,
  scheduleReconnect,
  fetchCandles,
  formatIndicator,
  formatPrice,
  mergeLiveCandle,
  toChartCandles,
  toChartRenko,
} from "./market";

const BTC_SYMBOL = "BTCUSDT";
const QUAD_DRAWINGS_STORAGE_KEY = "ricxz.btcQuadDrawings.v1";
const BTC_BB_PERIOD = 600;
const BTC_BB_MULTIPLIER = 1.001;
const BTC_BAND_COLOR = "#4c1d95";
const BTC_BAND_MIDDLE_COLOR = "rgba(248, 250, 252, 0.72)";
const BTC_EXTRA_BAND_COLORS = ["#8b5cf6", "#c084fc", "#a855f7"];
const BTC_EMA_COLOR = "#d4af37";
const BTC_EXTRA_EMA_COLOR = "#22c55e";
const BTC_LRC_COLOR = "#facc15";
const BTC_LSMA_COLOR = "#f8fafc";
const BTC_EXTRA_LSMA_COLOR = "#38bdf8";
const BTC_MA_COLOR = "#22c55e";
const BTC_EXTRA_MA_COLORS = ["#60a5fa", "#a78bfa", "#38bdf8"];
const BTC_EXTRA_VWMA_COLOR = "#38bdf8";
const BTC_PIVOT_COLOR = "#f59e0b";
const WOODIE_PIVOT_LEVELS = [
  { key: "p", label: "P" },
  { key: "r1", label: "R1" },
  { key: "r2", label: "R2" },
  { key: "r3", label: "R3" },
  { key: "r4", label: "R4" },
  { key: "s1", label: "S1" },
  { key: "s2", label: "S2" },
  { key: "s3", label: "S3" },
  { key: "s4", label: "S4" },
];
const BTC_VWMA_COLOR = "#f8fafc";
const STOCH_RSI_K_COLOR = "#38bdf8";
const STOCH_RSI_D_COLOR = "#f6c85f";
const STOCH_RSI_LEVEL_COLOR = "rgba(168, 179, 199, 0.42)";
const HIGH_FREQUENCY_RENDER_INTERVAL_MS = 5000;
const DESKTOP_RENDER_INTERVAL_MS = 2000;
const MOBILE_RENDER_INTERVAL_MS = 2000;
const OVERLAY_UPDATE_INTERVAL_MS = 80;
const MOBILE_RENDERABLE_BARS = 2000;
const DESKTOP_RENDERABLE_BARS = 3000;
const HIGH_FREQUENCY_VISIBLE_BARS = 1500;
const INITIAL_CANDLE_HISTORY_LIMIT = 4200;
const BTC_CANDLE_CHART_ID = "candles-1m";
const BTC_INTERVALS = { "1m": 60, "15m": 900, "1h": 3600, "4h": 14400 };
const renkoChart = BTC_QUAD_CHARTS.find(item => item.id === "renko-1d");
const candleChart = BTC_QUAD_CHARTS.find(item => item.id === BTC_CANDLE_CHART_ID);
const TOOLS = {
  cursor: "cursor",
  trend: "trend",
  ruler: "ruler",
  rectangle: "rectangle",
};

export default function BtcQuadView({ embedded = false, onClose, onFullscreen, theme, interval, onInterval }) {
  const [chartCandles, setChartCandles] = useState(() => ({}));
  const [monthlyCandles, setMonthlyCandles] = useState(() => []);
  const [errors, setErrors] = useState(() => ({}));
  const [liveBtcPrice, setLiveBtcPrice] = useState(null);
  const [reconnect, setReconnect] = useState(0);
  const failures = useRef(0);
  const [activeTool, setActiveTool] = useState(TOOLS.cursor);
  const [clearSignal, setClearSignal] = useState({ id: 0, target: null });
  const [selectedDrawing, setSelectedDrawing] = useState(null);
  const isCompact = useMediaQuery("(max-width: 820px)");
  const visibleCharts = useMemo(() => [
    interval === "15m" ? candleChart : {
      ...candleChart, interval, id: `btc-candle-${interval}`,
      title: `BTC ${interval}`, fallbackSeconds: BTC_INTERVALS[interval],
    },
    renkoChart,
  ], [interval]);
  const btcPrice = useMemo(() => {
    const sourceCandles = visibleCharts.map(item => chartCandles[item.id]).find(data => data?.length);
    return liveBtcPrice ?? sourceCandles?.at(-1)?.close ?? null;
  }, [chartCandles, liveBtcPrice, visibleCharts]);

  useEffect(() => {
    const controller = new AbortController();
    const sockets = [];
    const commitTimers = new Set();
    let reconnectPending = false;
    const retry = () => {
      if (reconnectPending || controller.signal.aborted) return;
      reconnectPending = true;
      scheduleReconnect(controller.signal, () => setReconnect(value => value + 1), failures.current++);
    };
    let receivedLivePrice = false;
    const configsByInterval = visibleCharts.reduce((groups, config) => {
      const group = groups.get(config.interval) || [];
      group.push(config);
      groups.set(config.interval, group);
      return groups;
    }, new Map());

    configsByInterval.forEach((configs, interval) => {
      const maxHistoryLimit = Math.max(...configs.map((config) => config.historyLimit));
      const maxHistoryConfig = configs.find((config) => config.historyLimit === maxHistoryLimit) || configs[0];
      const initialHistoryLimit = getInitialBtcHistoryLimit(maxHistoryConfig, maxHistoryLimit);
      const commitInterval = getChartRenderInterval(maxHistoryConfig, isCompact);
      let latestSourceCandles = [];
      let commitTimer = null;
      const assignCandlesToConfigs = (sourceCandles) => {
        setChartCandles((current) => {
          const next = { ...current };
          configs.forEach((config) => {
            next[config.id] = sourceCandles.slice(-config.historyLimit);
          });
          return next;
        });
      };
      const mergeSourceCandles = (olderCandles, newerCandles) => {
        const byOpenTime = new Map();
        olderCandles.forEach((candle) => byOpenTime.set(candle.openTime, candle));
        newerCandles.forEach((candle) => byOpenTime.set(candle.openTime, candle));
        return [...byOpenTime.values()]
          .sort((a, b) => a.openTime - b.openTime)
          .slice(-maxHistoryLimit);
      };
      const commitCandlesToConfigs = () => {
        commitTimers.delete(commitTimer);
        commitTimer = null;
        if (controller.signal.aborted || latestSourceCandles.length === 0) return;
        assignCandlesToConfigs(latestSourceCandles);
      };
      const scheduleChartCommit = () => {
        if (commitTimer) return;
        commitTimer = window.setTimeout(commitCandlesToConfigs, commitInterval);
        commitTimers.add(commitTimer);
      };
      const assignErrorToConfigs = (message) => {
        setErrors((current) => {
          const next = { ...current };
          configs.forEach((config) => {
            next[config.id] = message;
          });
          return next;
        });
      };

      fetchCandles(BTC_SYMBOL, initialHistoryLimit, controller.signal, interval)
        .then((candles) => {
          if (controller.signal.aborted) return;
          latestSourceCandles = candles;
          if (!receivedLivePrice && candles.length) setLiveBtcPrice(candles.at(-1).close);
          assignCandlesToConfigs(candles);
          assignErrorToConfigs("");

          if (initialHistoryLimit < maxHistoryLimit) {
            fetchCandles(BTC_SYMBOL, maxHistoryLimit, controller.signal, interval)
              .then((fullCandles) => {
                if (controller.signal.aborted) return;
                latestSourceCandles = mergeSourceCandles(fullCandles, latestSourceCandles);
                assignCandlesToConfigs(latestSourceCandles);
              })
              .catch(() => {
                // The quick chart is already usable; keep it on screen if deep history fails.
              });
          }

          const socket = new WebSocket(buildSocketUrl(BTC_SYMBOL, interval));
          socket.onclose = () => {
            retry();
            if (!controller.signal.aborted) assignErrorToConfigs("Reconectando...");
          };
          sockets.push(socket);
          socket.onmessage = (event) => {
            try {
              const payload = JSON.parse(event.data);
              if (controller.signal.aborted || payload?.s !== BTC_SYMBOL) return;
              const liveClose = Number(payload?.k?.c);
              if (Number.isFinite(liveClose)) {
                receivedLivePrice = true;
                if (!reconnectPending && sockets.length === configsByInterval.size &&
                    sockets.every(item => item.readyState === WebSocket.OPEN)) failures.current = 0;
                setLiveBtcPrice((current) => (current === liveClose ? current : liveClose));
              }
              latestSourceCandles = mergeLiveCandle(
                latestSourceCandles.length > 0 ? latestSourceCandles : candles,
                payload,
                maxHistoryLimit
              );
              scheduleChartCommit();
            } catch {
              assignErrorToConfigs("Falha no tempo real.");
            }
          };
          socket.onerror = () => {
            if (!controller.signal.aborted) {
              assignErrorToConfigs("Tempo real desconectado.");
            }
          };
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            assignErrorToConfigs(error?.message || "Nao foi possivel carregar este grafico.");
            retry();
          }
        });
    });

    return () => {
      controller.abort();
      commitTimers.forEach((timer) => window.clearTimeout(timer));
      sockets.forEach((socket) => socket.close());
    };
  }, [isCompact, visibleCharts, reconnect]);

  useEffect(() => {
    const controller = new AbortController();
    fetchCandles(BTC_SYMBOL, 8, controller.signal, "1M")
      .then((candles) => {
        if (!controller.signal.aborted) setMonthlyCandles(candles);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMonthlyCandles([]);
      });

    return () => controller.abort();
  }, []);

  return (
    <section className={embedded ? "btc-quad-panel" : "btc-quad-overlay"} aria-label="Graficos do BTC">
      <header className="btc-quad-topbar">
        <div>
          <p className="eyebrow">{isCompact ? "RicxZTrade" : "BTC Graf."}</p>
          <div className={isCompact ? "symbol-quote" : undefined}>
            <h2>BTCUSDT</h2>
            {isCompact && <span className="quote-value">{formatPrice(btcPrice)}</span>}
          </div>
        </div>
        <div className="btc-quad-actions">
          <div className="drawing-tools" aria-label="Ferramentas dos graficos BTC">
            <ToolButton
              label="Cursor"
              active={activeTool === TOOLS.cursor}
              onClick={() => setActiveTool(TOOLS.cursor)}
            >
              <MousePointer2 size={15} />
            </ToolButton>
            <ToolButton
              label="Linha de tendencia"
              active={activeTool === TOOLS.trend}
              onClick={() => setActiveTool(TOOLS.trend)}
            >
              <Slash size={15} />
            </ToolButton>
            <ToolButton
              label="Retângulo"
              active={activeTool === TOOLS.rectangle}
              onClick={() => {
                setActiveTool(TOOLS.rectangle);
              }}
            >
              <SquareDashed size={15} />
            </ToolButton>
            <ToolButton
              label="Regua"
              active={activeTool === TOOLS.ruler}
              onClick={() => setActiveTool(TOOLS.ruler)}
            >
              <Ruler size={15} />
            </ToolButton>
            <ToolButton
              label="Limpar desenhos"
              onClick={() => {
                if (!selectedDrawing) return;
                setClearSignal((current) => ({ id: current.id + 1, target: selectedDrawing }));
                setSelectedDrawing(null);
              }}
            >
              <Trash2 size={15} />
            </ToolButton>
          </div>
          {!isCompact && (
            <div className="btc-quad-quote-actions">
              <span className="btc-quad-price">{formatPrice(btcPrice)}</span>
            </div>
          )}
          {embedded ? (
            <button className="btc-quad-fullscreen" type="button" onClick={onFullscreen}>
              <Maximize2 size={15} />
              Tela cheia
            </button>
          ) : (
            <button className="btc-quad-close" type="button" onClick={onClose} aria-label={isCompact ? "Voltar para Altcoins" : "Fechar BTC Graf."}>
              <X size={18} />
              {isCompact && "Altcoins"}
            </button>
          )}
        </div>
      </header>

      <div className="btc-quad-grid">
        {visibleCharts.map((config) => (
          <BtcQuadChart
            key={config.id}
            onInterval={onInterval}
            candles={chartCandles[config.id] || []}
            config={config}
            error={errors[config.id]}
            activeTool={activeTool}
            clearSignal={clearSignal}
            isCompact={isCompact}
            monthlyCandles={monthlyCandles}
            selectedDrawing={selectedDrawing}
            setSelectedDrawing={setSelectedDrawing}
            theme={theme}
          />
        ))}
      </div>
    </section>
  );
}

const BtcQuadChart = memo(function BtcQuadChart({
  onInterval,
  activeTool,
  candles,
  clearSignal,
  config,
  error,
  isCompact,
  monthlyCandles,
  selectedDrawing,
  setSelectedDrawing,
  theme,
}) {
  const containerRef = useRef(null);
  const overlayRef = useRef(null);
  const chartRef = useRef(null);
  const priceSeriesRef = useRef(null);
  const stochRsiKLineRef = useRef(null);
  const stochRsiDLineRef = useRef(null);
  const extraVwmaLineRef = useRef(null);
  const fastLineRef = useRef(null);
  const middleLineRef = useRef(null);
  const extraBandLineRefs = useRef([]);
  const extraBandMiddleLineRefs = useRef([]);
  const pivotLineRefs = useRef([]);
  const pivotOverlayRef = useRef(null);
  const alertOverlayRef = useRef(null);
  const lrcLineRef = useRef(null);
  const lsmaLineRef = useRef(null);
  const extraLsmaLineRef = useRef(null);
  const extraLsmaLineRefs = useRef([]);
  const maLineRef = useRef(null);
  const extraMaLineRefs = useRef([]);
  const slowLineRef = useRef(null);
  const extraEmaLineRef = useRef(null);
  const renkoEmaLineRef = useRef(null);
  const renkoVwmaLineRef = useRef(null);
  const centeredOnceRef = useRef(false);
  const dataSyncTimeoutRef = useRef(null);
  const interactionTimeoutRef = useRef(null);
  const overlayUpdateTimeoutRef = useRef(null);
  const isInteractingRef = useRef(false);
  const lastOverlayUpdateAtRef = useRef(0);
  const lastHandledClearSignalRef = useRef(0);
  const lastDataSyncAtRef = useRef(0);
  const latestCandlesRef = useRef(candles);
  const seriesSyncRef = useRef(new Map());
  const activeToolRef = useRef(activeTool);
  const drawingsRef = useRef([]);
  const chartMetaRef = useRef(null);
  const [drawings, setDrawings] = useState(() => readStoredQuadDrawings(config.id));
  const [draftDrawing, setDraftDrawing] = useState(null);
  const [drawingContext, setDrawingContext] = useState({ chart: null, series: null });
  const [pricePaneHeight, setPricePaneHeight] = useState(null);
  const [renderCandles, setRenderCandles] = useState(() => candles);
  const [interactionRevision, setInteractionRevision] = useState(0);
  const [, forceOverlayUpdate] = useState(0);
  const palette = useMemo(() => getPalette(theme), [theme]);
  const bbColor = getChartBbColor(config);
  const bbMultiplier = getChartBbMultiplier(config);
  const bbPeriod = getChartBbPeriod(config);
  const extraBollingerBands = useMemo(() => getChartExtraBollingerBands(config), [config]);
  const emaOffset = getChartEmaOffset(config);
  const emaPeriod = getChartEmaPeriod(config);
  const extraEmaOffset = getChartExtraEmaOffset(config);
  const extraEmaPeriod = getChartExtraEmaPeriod(config);
  const showExtraEma = Number.isFinite(extraEmaPeriod);
  const extraVwmaColor = getChartExtraVwmaColor(config);
  const extraVwmaPeriod = getChartExtraVwmaPeriod(config);
  const showExtraVwma = Number.isFinite(extraVwmaPeriod);
  const lrcPeriod = getChartLrcPeriod(config);
  const showLrc = Number.isFinite(lrcPeriod);
  const lsmaPeriod = getChartLsmaPeriod(config);
  const showLsma = Number.isFinite(lsmaPeriod);
  const extraLsmaPeriod = getChartExtraLsmaPeriod(config);
  const showExtraLsma = Number.isFinite(extraLsmaPeriod);
  const extraLsmas = useMemo(() => getChartExtraLsmas(config), [config]);
  const maOffset = getChartMaOffset(config);
  const maPeriod = getChartMaPeriod(config);
  const showMa = Number.isFinite(maPeriod);
  const extraMovingAverages = useMemo(() => getChartExtraMovingAverages(config), [config]);
  const stochRsiConfig = useMemo(() => getChartStochRsiConfig(config), [config]);
  const showStochRsi = stochRsiConfig !== null;
  const showStochRsiD = showStochRsi && stochRsiConfig.showD;
  const vwmaPeriod = getChartVwmaPeriod(config);
  const vwmaColor = getChartVwmaColor(config);
  const showEma = config.showEma !== false;
  const showVwma = config.showVwma !== false;
  const showBollingerBands = config.showBollingerBands === true || (config.showBollingerBands !== false && !isOneMinuteCandleChart(config));
  const showBbMiddle = showBollingerBands && config.showBbMiddle === true;
  const bbMiddleColor = config.bbMiddleColor || BTC_BAND_MIDDLE_COLOR;
  const pivotConfig = useMemo(() => getChartPivotsConfig(config), [config]);
  const showPivots = pivotConfig !== null;
  const pivotLineCount = showPivots ? pivotConfig.periodsBack * WOODIE_PIVOT_LEVELS.length : 0;
  const fullChartData = useMemo(() => sanitizeChartData(toChartData(renderCandles, config)), [renderCandles, config]);
  const chartData = useMemo(
    () => trimRenderableChartData(fullChartData, config, isCompact),
    [fullChartData, config, isCompact]
  );
  const stochRsiData = useMemo(
    () => showStochRsi ? toChartStochRsi(fullChartData, stochRsiConfig) : { k: [], d: [] },
    [fullChartData, showStochRsi, stochRsiConfig]
  );
  const bandFillData = useMemo(
    () => showBollingerBands ? clipBandLines(toChartBandLinesFromBars(fullChartData, bbPeriod, bbMultiplier), chartData) : null,
    [bbMultiplier, bbPeriod, chartData, fullChartData, showBollingerBands]
  );
  const fullBands = useMemo(
    () => extraBollingerBands.map(band => toChartBandLinesFromBars(fullChartData, band.period, band.multiplier)),
    [extraBollingerBands, fullChartData]
  );
  const secondaryBandData = useMemo(
    () => fullBands.map(band => clipBandLines(band, chartData)),
    [fullBands, chartData]
  );
  const alert = config.type === "renko" ? fullBands[0]?.middle.at(-1)?.value : null;
  const pivotLineData = useMemo(
    () => showPivots ? toChartPivots(fullChartData, pivotConfig, monthlyCandles) : [],
    [fullChartData, monthlyCandles, pivotConfig, showPivots]
  );
  const chartMeta = useMemo(
    () => buildChartMeta(chartData, config.fallbackSeconds, config.type === "renko" ? "bricks" : "candles"),
    [chartData, config.fallbackSeconds, config.type]
  );

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const containerElement = containerRef.current;
    const seriesSyncMap = seriesSyncRef.current;

    const chart = createChart(containerElement, {
      autoSize: true,
      height: 300,
      layout: {
        background: { type: ColorType.Solid, color: palette.background },
        textColor: palette.text,
        fontSize: isCompact ? 8 : 12,
        fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
      },
      localization: {
        priceFormatter: isCompact ? formatCompactPriceScale : undefined,
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      rightPriceScale: {
        entireTextOnly: !isCompact,
        borderColor: palette.border,
        minimumWidth: 0,
        textColor: isCompact ? "transparent" : palette.text,
        ticksVisible: false,
        visible: true,
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: formatTickTime,
      },
      crosshair: {
        mode: 0,
      },
      handleScale: {
        axisDoubleClickReset: {
          price: true,
          time: true,
        },
        axisPressedMouseMove: {
          price: true,
          time: true,
        },
        pinch: true,
      },
      handleScroll: {
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
    });

    const priceSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#1fbf75",
      downColor: "#ef5b5b",
      borderUpColor: "#1fbf75",
      borderDownColor: "#ef5b5b",
      wickUpColor: "#1fbf75",
      wickDownColor: "#ef5b5b",
      priceFormat: {
        type: "price",
        precision: 0,
        minMove: 1,
      },
      lastValueVisible: !isCompact,
    });
    priceSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.12,
        bottom: 0.14,
      },
    });

    const fastLine = showBollingerBands ? chart.addSeries(LineSeries, {
      color: bbColor,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const slowLine = showBollingerBands ? chart.addSeries(LineSeries, {
      color: bbColor,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const middleLine = showBbMiddle ? chart.addSeries(LineSeries, {
      color: bbMiddleColor,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const extraBandLines = extraBollingerBands.flatMap((band, index) => {
      const color = band.color || BTC_EXTRA_BAND_COLORS[index % BTC_EXTRA_BAND_COLORS.length];
      return [
        chart.addSeries(LineSeries, {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: !isCompact,
          title: "",
        }),
        chart.addSeries(LineSeries, {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: !isCompact,
          title: "",
        }),
      ];
    });
    const extraBandMiddleLines = extraBollingerBands.map((band, index) => {
      const color = band.middleColor || band.color || BTC_EXTRA_BAND_COLORS[index % BTC_EXTRA_BAND_COLORS.length];
      return chart.addSeries(LineSeries, {
        color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: !isCompact && band.showMiddle,
        title: "",
      });
    });
    if (showPivots) {
      pivotOverlayRef.current = createPivotOverlay(chart, priceSeries, isCompact, pivotConfig.color);
      priceSeries.attachPrimitive(pivotOverlayRef.current);
    }
    // Keep native series for autoscaling. The pane primitive draws the projected levels.
    const pivotLines = Array.from({ length: pivotLineCount }, () => chart.addSeries(LineSeries, {
      lineVisible: false,
      crosshairMarkerVisible: false,
      color: pivotConfig?.color || BTC_PIVOT_COLOR,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      title: "",
    }));

    const extraVwmaLine = showExtraVwma ? chart.addSeries(LineSeries, {
      color: extraVwmaColor,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const lsmaLine = showLsma ? chart.addSeries(LineSeries, {
      color: BTC_LSMA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;
    const extraLsmaLine = showExtraLsma ? chart.addSeries(LineSeries, {
      color: BTC_EXTRA_LSMA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;
    const extraLsmaLines = extraLsmas.map((lineConfig) => chart.addSeries(LineSeries, {
      color: lineConfig.color === BTC_LSMA_COLOR ? palette.lsma : lineConfig.color || BTC_EXTRA_LSMA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }));

    const lrcLine = showLrc ? chart.addSeries(LineSeries, {
      color: BTC_LRC_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const maLine = showMa ? chart.addSeries(LineSeries, {
      color: BTC_MA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;
    const extraMaLines = extraMovingAverages.map((ma, index) => chart.addSeries(LineSeries, {
      color: ma.color || BTC_EXTRA_MA_COLORS[index % BTC_EXTRA_MA_COLORS.length],
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }));

    const extraEmaLine = showExtraEma ? chart.addSeries(LineSeries, {
      color: BTC_EXTRA_EMA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;

    const renkoEmaLine = showEma ? chart.addSeries(LineSeries, {
      color: BTC_EMA_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;
    const renkoVwmaLine = showVwma ? chart.addSeries(LineSeries, {
      color: vwmaColor,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
    }) : null;
    const stochRsiKLine = showStochRsi ? chart.addSeries(LineSeries, {
      color: STOCH_RSI_K_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
      autoscaleInfoProvider: () => ({
        priceRange: { minValue: 0, maxValue: 100 },
      }),
    }, 1) : null;
    const stochRsiDLine = showStochRsiD ? chart.addSeries(LineSeries, {
      color: STOCH_RSI_D_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: !isCompact,
      title: "",
      autoscaleInfoProvider: () => ({
        priceRange: { minValue: 0, maxValue: 100 },
      }),
    }, 1) : null;

    if (stochRsiKLine) {
      [20, 80].forEach((price) => {
        stochRsiKLine.createPriceLine({
          price,
          color: STOCH_RSI_LEVEL_COLOR,
          lineStyle: LineStyle.Dashed,
          lineWidth: 1,
          axisLabelVisible: false,
          title: "",
        });
      });
      const panes = chart.panes();
      panes[0]?.setStretchFactor(3);
      panes[1]?.setStretchFactor(1);
    }

    const handleChartClick = (param) => {
      if (activeToolRef.current !== TOOLS.cursor || !param?.point) return;

      const drawing = findNearestDrawing(
        param.point,
        drawingsRef.current,
        chart,
        priceSeries,
        chartMetaRef.current
      );
      setSelectedDrawing(drawing ? { chartId: config.id, id: drawing.id } : null);
    };

    chartRef.current = chart;
    if (config.type === "renko") {
      alertOverlayRef.current = createRenkoAlertOverlay(priceSeries);
      priceSeries.attachPrimitive(alertOverlayRef.current);
    }
    priceSeriesRef.current = priceSeries;
    stochRsiKLineRef.current = stochRsiKLine;
    stochRsiDLineRef.current = stochRsiDLine;
    extraVwmaLineRef.current = extraVwmaLine;
    fastLineRef.current = fastLine;
    middleLineRef.current = middleLine;
    extraBandLineRefs.current = extraBandLines;
    extraBandMiddleLineRefs.current = extraBandMiddleLines;
    pivotLineRefs.current = pivotLines;
    lrcLineRef.current = lrcLine;
    lsmaLineRef.current = lsmaLine;
    extraLsmaLineRef.current = extraLsmaLine;
    extraLsmaLineRefs.current = extraLsmaLines;
    maLineRef.current = maLine;
    extraMaLineRefs.current = extraMaLines;
    slowLineRef.current = slowLine;
    extraEmaLineRef.current = extraEmaLine;
    renkoEmaLineRef.current = renkoEmaLine;
    renkoVwmaLineRef.current = renkoVwmaLine;
    setDrawingContext({ chart, series: priceSeries });

    const scheduleOverlayUpdate = () => {
      if (isInteractingRef.current) return;
      const hasOverlayContent = (
        showBollingerBands ||
        showPivots ||
        drawingsRef.current.length > 0
      );
      if (!hasOverlayContent) return;

      const updateOverlay = () => {
        overlayUpdateTimeoutRef.current = null;
        lastOverlayUpdateAtRef.current = Date.now();
        forceOverlayUpdate((value) => value + 1);
      };

      if (overlayUpdateTimeoutRef.current) return;
      const elapsed = Date.now() - lastOverlayUpdateAtRef.current;
      overlayUpdateTimeoutRef.current = window.setTimeout(
        updateOverlay,
        Math.max(0, OVERLAY_UPDATE_INTERVAL_MS - elapsed)
      );
    };

    const syncPaneHeight = () => {
      const height = getPricePaneHeight(chart);
      if (height) setPricePaneHeight(height);
      scheduleOverlayUpdate();
    };

    const observer = new ResizeObserver(() => {
      chart.applyOptions({ autoSize: true });
      window.requestAnimationFrame(syncPaneHeight);
    });
    observer.observe(containerElement);
    chart.timeScale().subscribeVisibleLogicalRangeChange(scheduleOverlayUpdate);
    chart.subscribeClick(handleChartClick);
    window.requestAnimationFrame(syncPaneHeight);

    const finishInteraction = () => {
      interactionTimeoutRef.current = null;
      if (!isInteractingRef.current) return;
      isInteractingRef.current = false;
      scheduleOverlayUpdate();
      setInteractionRevision((value) => value + 1);
    };
    const markInteraction = () => {
      isInteractingRef.current = true;
      if (dataSyncTimeoutRef.current) {
        window.clearTimeout(dataSyncTimeoutRef.current);
        dataSyncTimeoutRef.current = null;
      }
    };
    const scheduleInteractionFinish = (delay = 140) => {
      if (interactionTimeoutRef.current) {
        window.clearTimeout(interactionTimeoutRef.current);
      }
      interactionTimeoutRef.current = window.setTimeout(finishInteraction, delay);
    };
    const handlePointerUp = () => {
      scheduleInteractionFinish();
    };
    const handleWheel = () => {
      markInteraction();
      scheduleInteractionFinish(180);
    };

    containerElement.addEventListener("pointerdown", markInteraction, { passive: true, capture: true });
    containerElement.addEventListener("touchstart", markInteraction, { passive: true, capture: true });
    containerElement.addEventListener("wheel", handleWheel, { passive: true, capture: true });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    window.addEventListener("pointercancel", handlePointerUp, { passive: true });
    window.addEventListener("touchend", handlePointerUp, { passive: true });
    window.addEventListener("touchcancel", handlePointerUp, { passive: true });

    return () => {
      if (dataSyncTimeoutRef.current) {
        window.clearTimeout(dataSyncTimeoutRef.current);
        dataSyncTimeoutRef.current = null;
      }
      if (overlayUpdateTimeoutRef.current) {
        window.clearTimeout(overlayUpdateTimeoutRef.current);
        overlayUpdateTimeoutRef.current = null;
      }
      if (interactionTimeoutRef.current) {
        window.clearTimeout(interactionTimeoutRef.current);
        interactionTimeoutRef.current = null;
      }
      containerElement.removeEventListener("pointerdown", markInteraction, true);
      containerElement.removeEventListener("touchstart", markInteraction, true);
      containerElement.removeEventListener("wheel", handleWheel, true);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("touchend", handlePointerUp);
      window.removeEventListener("touchcancel", handlePointerUp);
      observer.disconnect();
      chart.unsubscribeClick(handleChartClick);
      chart.remove();
      chartRef.current = null;
      alertOverlayRef.current = null;
      priceSeriesRef.current = null;
      stochRsiKLineRef.current = null;
      stochRsiDLineRef.current = null;
      extraVwmaLineRef.current = null;
      fastLineRef.current = null;
      middleLineRef.current = null;
      extraBandLineRefs.current = [];
      extraBandMiddleLineRefs.current = [];
      pivotLineRefs.current = [];
      pivotOverlayRef.current = null;
      lrcLineRef.current = null;
      lsmaLineRef.current = null;
      extraLsmaLineRef.current = null;
      extraLsmaLineRefs.current = [];
      maLineRef.current = null;
      extraMaLineRefs.current = [];
      slowLineRef.current = null;
      extraEmaLineRef.current = null;
      renkoEmaLineRef.current = null;
      renkoVwmaLineRef.current = null;
      seriesSyncMap.clear();
      setDrawingContext({ chart: null, series: null });
      centeredOnceRef.current = false;
      isInteractingRef.current = false;
    };
  }, [bbColor, bbMiddleColor, config, extraBollingerBands, extraLsmas, extraMovingAverages, extraVwmaColor, isCompact, palette, pivotConfig, pivotLineCount, setSelectedDrawing, showBbMiddle, showBollingerBands, showEma, showExtraEma, showExtraLsma, showExtraVwma, showLrc, showLsma, showMa, showPivots, showStochRsi, showStochRsiD, showVwma, vwmaColor]);

  useEffect(() => {
    latestCandlesRef.current = candles;

    const syncCandles = () => {
      dataSyncTimeoutRef.current = null;
      lastDataSyncAtRef.current = Date.now();
      setRenderCandles(latestCandlesRef.current);
    };
    const scheduleCandlesSync = (delay) => {
      if (dataSyncTimeoutRef.current) {
        window.clearTimeout(dataSyncTimeoutRef.current);
      }
      dataSyncTimeoutRef.current = window.setTimeout(syncCandles, delay);
    };

    if (isInteractingRef.current) {
      return undefined;
    }

    const renderInterval = getChartRenderInterval(config, isCompact);
    if (renderInterval === 0) {
      scheduleCandlesSync(0);
      return undefined;
    }

    const now = Date.now();
    const elapsed = now - lastDataSyncAtRef.current;
    if (!lastDataSyncAtRef.current || elapsed >= renderInterval) {
      scheduleCandlesSync(0);
      return undefined;
    }

    if (!dataSyncTimeoutRef.current) {
      scheduleCandlesSync(renderInterval - elapsed);
    }

    return undefined;
  }, [candles, config, interactionRevision, isCompact]);

  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);

  useEffect(() => {
    drawingsRef.current = drawings;
  }, [drawings]);

  useEffect(() => {
    chartMetaRef.current = chartMeta;
  }, [chartMeta]);

  useEffect(() => {
    writeStoredQuadDrawings(config.id, drawings);
  }, [config.id, drawings]);

  useEffect(() => {
    if (clearSignal.id === 0 || lastHandledClearSignalRef.current === clearSignal.id) return;
    lastHandledClearSignalRef.current = clearSignal.id;

    queueMicrotask(() => {
      const targetDrawing = clearSignal.target;
      setDrawings((current) => {
        if (targetDrawing) {
          return targetDrawing.chartId === config.id
            ? current.filter((drawing) => drawing.id !== targetDrawing.id)
            : current;
        }
        return [];
      });
      setDraftDrawing(null);
    });
  }, [clearSignal, config.id]);

  useEffect(() => {
    queueMicrotask(() => setDraftDrawing(null));
  }, [activeTool]);

  useEffect(() => {
    if (!chartRef.current || !priceSeriesRef.current) return;
    if (isInteractingRef.current) return;

    const incrementalSync = isHighFrequencyChart(config);

    try {
      if (alertOverlayRef.current) alertOverlayRef.current.signal = alert;
      syncSeriesData(priceSeriesRef.current, chartData, seriesSyncRef.current, "price", incrementalSync);
      syncSeriesData(
        stochRsiKLineRef.current,
        showStochRsi ? clipLineData(stochRsiData.k, chartData) : [],
        seriesSyncRef.current,
        "stochRsiK",
        incrementalSync
      );
      syncSeriesData(
        stochRsiDLineRef.current,
        showStochRsiD ? clipLineData(stochRsiData.d, chartData) : [],
        seriesSyncRef.current,
        "stochRsiD",
        incrementalSync
      );
      syncSeriesData(
        extraVwmaLineRef.current,
        showExtraVwma ? clipLineData(toChartLineVwma(fullChartData, extraVwmaPeriod), chartData) : [],
        seriesSyncRef.current,
        "extraVwma",
        incrementalSync
      );
      syncSeriesData(
        fastLineRef.current,
        showBollingerBands ? bandFillData?.upper || [] : [],
        seriesSyncRef.current,
        "bbUpper",
        incrementalSync
      );
      syncSeriesData(
        middleLineRef.current,
        showBbMiddle ? bandFillData?.middle || [] : [],
        seriesSyncRef.current,
        "bbMiddle",
        incrementalSync
      );
      secondaryBandData.forEach((bandData, index) => {
        syncSeriesData(
          extraBandLineRefs.current[index * 2],
          bandData?.upper || [],
          seriesSyncRef.current,
          `extraBbUpper-${index}`,
          incrementalSync
        );
        syncSeriesData(
          extraBandLineRefs.current[index * 2 + 1],
          bandData?.lower || [],
          seriesSyncRef.current,
          `extraBbLower-${index}`,
          incrementalSync
        );
        syncSeriesData(
          extraBandMiddleLineRefs.current[index],
          extraBollingerBands[index]?.showMiddle ? bandData?.middle || [] : [],
          seriesSyncRef.current,
          `extraBbMiddle-${index}`,
          incrementalSync
        );
      });
      if (pivotOverlayRef.current) {
        pivotOverlayRef.current.lines = pivotLineData;
        pivotOverlayRef.current.meta = chartMetaRef.current;
      }
      pivotLineRefs.current.forEach((series, index) => {
        syncSeriesData(
          series,
          pivotLineData[index]?.data || [],
          seriesSyncRef.current,
          `pivot-${index}`,
          incrementalSync
        );
      });
      syncSeriesData(
        lrcLineRef.current,
        showLrc ? clipLineData(toChartLineLsma(fullChartData, lrcPeriod), chartData) : [],
        seriesSyncRef.current,
        "lrc",
        incrementalSync
      );
      syncSeriesData(
        lsmaLineRef.current,
        showLsma ? clipLineData(toChartLineLsma(fullChartData, lsmaPeriod), chartData) : [],
        seriesSyncRef.current,
        "lsma",
        incrementalSync
      );
      syncSeriesData(
        extraLsmaLineRef.current,
        showExtraLsma ? clipLineData(toChartLineLsma(fullChartData, extraLsmaPeriod), chartData) : [],
        seriesSyncRef.current,
        "extraLsma",
        incrementalSync
      );
      extraLsmaLineRefs.current.forEach((line, index) => {
        const lineConfig = extraLsmas[index];
        syncSeriesData(
          line,
          lineConfig ? clipLineData(toChartLineLsma(fullChartData, lineConfig.period), chartData) : [],
          seriesSyncRef.current,
          `extraLsma-${index}`,
          incrementalSync
        );
      });
      syncSeriesData(
        maLineRef.current,
        showMa ? clipLineData(toChartLineMaOffset(fullChartData, maPeriod, maOffset, config.fallbackSeconds), chartData) : [],
        seriesSyncRef.current,
        "ma",
        incrementalSync
      );
      extraMovingAverages.forEach((ma, index) => {
        syncSeriesData(
          extraMaLineRefs.current[index],
          clipLineData(toChartLineMaOffset(fullChartData, ma.period, ma.offset, config.fallbackSeconds), chartData),
          seriesSyncRef.current,
          `extraMa-${index}`,
          incrementalSync
        );
      });
      syncSeriesData(
        slowLineRef.current,
        showBollingerBands ? bandFillData?.lower || [] : [],
        seriesSyncRef.current,
        "bbLower",
        incrementalSync
      );
      syncSeriesData(
        extraEmaLineRef.current,
        showExtraEma ? clipLineData(toChartLineEmaOffset(fullChartData, extraEmaPeriod, extraEmaOffset, config.fallbackSeconds), chartData) : [],
        seriesSyncRef.current,
        "extraEma",
        incrementalSync
      );
      syncSeriesData(
        renkoEmaLineRef.current,
        showEma ? clipLineData(toChartLineEmaOffset(fullChartData, emaPeriod, emaOffset, config.fallbackSeconds), chartData) : [],
        seriesSyncRef.current,
        "ema",
        incrementalSync
      );
      syncSeriesData(
        renkoVwmaLineRef.current,
        showVwma ? clipLineData(toChartLineVwma(fullChartData, vwmaPeriod), chartData) : [],
        seriesSyncRef.current,
        "vwma",
        incrementalSync
      );
    } catch {
      return;
    }

    if (chartData.length > 0 && !centeredOnceRef.current) {
      showRecentBars(chartRef.current, getChartVisibleBars(config), chartData.length, getChartRightOffset(config));
      centeredOnceRef.current = true;
    }
  }, [alert, bandFillData, chartData, config, emaOffset, emaPeriod, extraBollingerBands, extraEmaOffset, extraEmaPeriod, extraLsmaPeriod, extraLsmas, extraMovingAverages, extraVwmaPeriod, fullChartData, interactionRevision, isCompact, lrcPeriod, lsmaPeriod, maOffset, maPeriod, pivotLineData, secondaryBandData, showBbMiddle, showBollingerBands, showEma, showExtraEma, showExtraLsma, showExtraVwma, showLrc, showLsma, showMa, showStochRsi, showStochRsiD, showVwma, stochRsiData, vwmaPeriod]);

  const handleToolClick = (event) => {
    if (activeTool === TOOLS.cursor) return;
    const point = readChartPoint(event, overlayRef.current, chartRef.current, priceSeriesRef.current, chartMeta);
    if (!point) return;

    event.preventDefault();
    if (!draftDrawing || draftDrawing.type !== activeTool) {
      setDraftDrawing({
        id: `draft-${Date.now()}`,
        type: activeTool,
        start: point,
        end: point,
      });
      return;
    }

    const completed = {
      ...draftDrawing,
      id: `${config.id}-${draftDrawing.type}-${Date.now()}`,
      end: point,
    };

    if (getPointDistance(completed.start, completed.end) > 4) {
      setDrawings((current) => [...current, completed]);
      setSelectedDrawing({ chartId: config.id, id: completed.id });
    }
    setDraftDrawing(null);
  };

  const handleToolPointerMove = (event) => {
    if (!draftDrawing) return;
    const point = readChartPoint(event, overlayRef.current, chartRef.current, priceSeriesRef.current, chartMeta);
    if (!point) return;
    setDraftDrawing((current) => (current ? { ...current, end: point } : current));
  };

  const legends = [
    showBollingerBands ? formatBbLegend(bbPeriod, bbMultiplier) : null,
    ...extraBollingerBands.map((band) => formatBbLegend(band.period, band.multiplier)),
    showEma ? formatEmaLegend(emaPeriod, emaOffset) : null,
    showExtraEma ? formatEmaLegend(extraEmaPeriod, extraEmaOffset) : null,
    showLrc ? `LRC ${lrcPeriod}` : null,
    showLsma ? `LSMA ${lsmaPeriod}` : null,
    showExtraLsma ? `LSMA ${extraLsmaPeriod}` : null,
    ...extraLsmas.map((line) => `LSMA ${line.period}`),
    showMa ? formatMaLegend(maPeriod, maOffset) : null,
    ...extraMovingAverages.map((ma) => formatMaLegend(ma.period, ma.offset)),
    showExtraVwma ? `VWMA ${extraVwmaPeriod}` : null,
    showVwma ? `VWMA ${vwmaPeriod}` : null,
    showPivots ? formatPivotsLegend(pivotConfig) : null,
    showStochRsi ? formatStochRsiLegend(stochRsiConfig) : null,
  ].filter(Boolean);

  return (
    <article className={getChartCardClassName(config)}>
      <div className="btc-quad-card-header">
        <strong>{config.title}</strong>
        {config.type === "candles" && (
          <div className="btc-intervals" role="group" aria-label="Período das velas BTC">
            {Object.keys(BTC_INTERVALS).map(value => (
              <button key={value} type="button" aria-pressed={config.interval === value}
                onClick={() => onInterval(value)}>{value}</button>
            ))}
          </div>
        )}
        <div className="btc-quad-card-meta">
          <span>{legends.join(" / ")}</span>
        </div>
      </div>
      <div className="btc-quad-chart-area">
        <div className="btc-quad-canvas" ref={containerRef} />
        <div className="btc-price-scale-hint" aria-hidden="true">
          <ArrowUp className="btc-scale-arrow up" size={22} strokeWidth={2.4} />
          <ArrowDown className="btc-scale-arrow down" size={22} strokeWidth={2.4} />
        </div>
        <svg
          ref={overlayRef}
          className={activeTool === TOOLS.cursor ? "drawing-overlay idle" : "drawing-overlay active"}
          style={pricePaneHeight ? { height: `${pricePaneHeight}px` } : undefined}
          onClick={activeTool === TOOLS.rectangle ? undefined : handleToolClick}
          onPointerDown={activeTool === TOOLS.rectangle ? event =>
            rectangleEvents(draftDrawing, handleToolClick).onPointerDown(event) : undefined}
          onPointerUp={activeTool === TOOLS.rectangle ? event =>
            rectangleEvents(draftDrawing, handleToolClick).onPointerUp(event) : undefined}
          onPointerMove={handleToolPointerMove}
          onPointerCancel={() => setDraftDrawing(null)}
        >
          {showBollingerBands ? (
            <BollingerBandFill
              chart={drawingContext.chart}
              chartMeta={chartMeta}
              lower={bandFillData?.lower}
              series={drawingContext.series}
              upper={bandFillData?.upper}
            />
          ) : null}
          <LiveDrawings chart={drawingContext.chart} enabled={drawings.length > 0 || !!draftDrawing}>
            {() => [...drawings, draftDrawing].filter(Boolean).map((drawing) => (
            <DrawingLayer
              key={drawing.id}
              drawing={drawing}
              onEdit={updated => setDrawings(items => items.map(item => item.id === updated.id ? updated : item))}
              chart={drawingContext.chart}
              series={drawingContext.series}
              chartMeta={chartMeta}
              draft={drawing.id.startsWith("draft")}
              selected={selectedDrawing?.chartId === config.id && selectedDrawing.id === drawing.id}
            />
            ))}
          </LiveDrawings>
        </svg>
      </div>
      {error ? <div className="btc-quad-error">{error}</div> : null}
      {!error && candles.length === 0 ? <div className="btc-quad-loading">Carregando...</div> : null}
    </article>
  );
});

function ToolButton({ active = false, children, label, onClick }) {
  return (
    <button
      type="button"
      className={active ? "tool-button active" : "tool-button"}
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function getChartBbMultiplier(config) {
  return Number.isFinite(config?.bbMultiplier) ? config.bbMultiplier : BTC_BB_MULTIPLIER;
}

function getChartCardClassName(config) {
  const classes = ["btc-quad-card"];
  if (config?.type === "candles") classes.push("btc-quad-card-normal-1m");
  if (config?.id === "candles-15m-lsma") classes.push("btc-quad-card-normal-15m");
  if (config?.id === "renko-4h") classes.push("btc-quad-card-renko-4h");
  if (config?.id === "renko-1d") classes.push("btc-quad-card-renko-15m");
  return classes.join(" ");
}

function getChartBbColor(config) {
  return typeof config?.bbColor === "string" ? config.bbColor : BTC_BAND_COLOR;
}

function getChartBbPeriod(config) {
  return Number.isFinite(config?.bbPeriod) ? config.bbPeriod : BTC_BB_PERIOD;
}

function getChartExtraBollingerBands(config) {
  if (!Array.isArray(config?.extraBollingerBands)) return [];
  return config.extraBollingerBands.filter((band) => (
    Number.isFinite(band?.period) && Number.isFinite(band?.multiplier)
  )).map((band) => ({
    color: typeof band.color === "string" ? band.color : null,
    middleColor: typeof band.middleColor === "string" ? band.middleColor : null,
    period: band.period,
    multiplier: band.multiplier,
    showMiddle: band.showMiddle === true,
  }));
}

function getChartPivotsConfig(config) {
  const source = config?.pivots;
  const type = source?.type === "traditional" ? "traditional" : source?.type === "woodie" ? "woodie" : null;
  const timeframe = source?.timeframe === "daily" ? "daily" : source?.timeframe === "monthly" ? "monthly" : null;
  if (!type || !timeframe) return null;
  if (type === "woodie" && timeframe !== "monthly") return null;
  if (type === "traditional" && timeframe !== "daily") return null;

  const periodsBack = Math.min(12, Math.max(1, Math.trunc(Number(source.periodsBack) || 0)));
  return {
    color: typeof source.color === "string" ? source.color : BTC_PIVOT_COLOR,
    periodsBack,
    timeframe,
    type,
  };
}

function getChartEmaPeriod(config) {
  return Number.isFinite(config?.emaPeriod) ? config.emaPeriod : BTC_QUAD_EMA_PERIOD;
}

function getChartEmaOffset(config) {
  return Number.isFinite(config?.emaOffset) ? config.emaOffset : 0;
}

function getChartExtraEmaPeriod(config) {
  return Number.isFinite(config?.extraEmaPeriod) ? config.extraEmaPeriod : null;
}

function getChartExtraEmaOffset(config) {
  return Number.isFinite(config?.extraEmaOffset) ? config.extraEmaOffset : 0;
}

function getChartExtraVwmaColor(config) {
  return typeof config?.extraVwmaColor === "string" ? config.extraVwmaColor : BTC_EXTRA_VWMA_COLOR;
}

function getChartExtraVwmaPeriod(config) {
  return Number.isFinite(config?.extraVwmaPeriod) ? config.extraVwmaPeriod : null;
}

function getChartLsmaPeriod(config) {
  return Number.isFinite(config?.lsmaPeriod) ? config.lsmaPeriod : null;
}

function getChartExtraLsmas(config) {
  return Array.isArray(config.extraLsmaPeriods)
    ? config.extraLsmaPeriods.filter((item) => Number.isFinite(item?.period))
    : [];
}

function getChartExtraLsmaPeriod(config) {
  return Number.isFinite(config?.extraLsmaPeriod) ? config.extraLsmaPeriod : null;
}

function getChartLrcPeriod(config) {
  return Number.isFinite(config?.lrcPeriod) ? config.lrcPeriod : null;
}

function getChartMaPeriod(config) {
  return Number.isFinite(config?.maPeriod) ? config.maPeriod : null;
}

function getChartMaOffset(config) {
  return Number.isFinite(config?.maOffset) ? config.maOffset : 0;
}

function getChartExtraMovingAverages(config) {
  if (!Array.isArray(config?.extraMaPeriods)) return [];

  return config.extraMaPeriods
    .map((ma, index) => {
      const source = typeof ma === "number" ? { period: ma } : ma;
      const period = Number(source?.period);
      const offset = Number(source?.offset ?? 0);
      if (!Number.isFinite(period) || period <= 0 || !Number.isFinite(offset)) return null;

      return {
        color: typeof source?.color === "string" ? source.color : BTC_EXTRA_MA_COLORS[index % BTC_EXTRA_MA_COLORS.length],
        offset,
        period,
      };
    })
    .filter(Boolean);
}

function getChartStochRsiConfig(config) {
  const source = config?.stochRsi;
  if (!source) return null;

  const values = {
    rsiPeriod: Number(source.rsiPeriod),
    stochPeriod: Number(source.stochPeriod),
    smoothK: Number(source.smoothK),
    smoothD: Number(source.smoothD),
  };

  return Object.values(values).every((value) => Number.isInteger(value) && value > 0)
    ? { ...values, showD: source.showD !== false }
    : null;
}

function getChartVwmaPeriod(config) {
  return Number.isFinite(config?.vwmaPeriod) ? config.vwmaPeriod : BTC_QUAD_VWMA_PERIOD;
}

function getChartVwmaColor(config) {
  return typeof config?.vwmaColor === "string" ? config.vwmaColor : BTC_VWMA_COLOR;
}

function getChartVisibleBars(config) {
  return Number.isFinite(config?.visibleBars) ? config.visibleBars : 150;
}

function getChartRightOffset(config) {
  return Math.max(
    5,
    Number.isFinite(config?.maOffset) ? config.maOffset + 5 : 5
  );
}

function formatBbLegend(period, multiplier) {
  return `BB ${period} ${multiplier}`;
}

function formatEmaLegend(period, offset = 0) {
  return offset ? `EMA ${period} off ${offset}` : `EMA ${period}`;
}

function formatMaLegend(period, offset = 0) {
  return offset ? `MA ${period} off ${offset}` : `MA ${period}`;
}

function formatStochRsiLegend(config) {
  const dLabel = config.showD ? ` D${config.smoothD}` : "";
  return `Stoch RSI ${config.rsiPeriod}/${config.stochPeriod} K${config.smoothK}${dLabel}`;
}

function toChartData(candles, config) {
  if (config?.type === "renko") {
    return toChartRenko(candles, config.boxSize || 1, {
      down: config.projectedDownColor,
      up: config.projectedUpColor,
    });
  }

  return toChartCandles(candles);
}

function sanitizeChartData(data) {
  if (!Array.isArray(data) || data.length === 0) return [];

  const byTime = new Map();
  data.forEach((item) => {
    if (
      !Number.isFinite(item?.time) ||
      !Number.isFinite(item.open) ||
      !Number.isFinite(item.high) ||
      !Number.isFinite(item.low) ||
      !Number.isFinite(item.close)
    ) {
      return;
    }

    byTime.set(item.time, item);
  });

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function formatPivotsLegend(config) {
  if (!config) return "Pivos";
  const type = config.type === "traditional" ? "Tradicional" : "Woodie";
  const timeframe = config.timeframe === "daily" ? "diario" : "mensal";
  return "Pivos " + type + " " + timeframe;
}

function toChartPivots(bars, config, monthlyCandles = []) {
  if (config?.type === "woodie" && config?.timeframe === "monthly") {
    return toChartMonthlyWoodiePivots(bars, config.periodsBack, monthlyCandles);
  }
  if (config?.type === "traditional" && config?.timeframe === "daily") {
    return toChartDailyTraditionalPivots(bars, config.periodsBack);
  }
  return [];
}

function toChartMonthlyWoodiePivots(bars, periodsBack, monthlyCandles = []) {
  if (!Array.isArray(bars) || bars.length < 2) return [];

  const monthlyBars = sanitizeChartData(toChartCandles(monthlyCandles));
  if (monthlyBars.length >= 2) {
    return toMonthlyWoodiePivotsFromMonthlyBars(monthlyBars, bars, periodsBack);
  }

  const monthsByKey = new Map();
  bars.forEach((bar) => {
    if (![bar?.time, bar?.open, bar?.high, bar?.low, bar?.close].every(Number.isFinite)) return;
    const date = new Date(bar.time * 1000);
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
    const month = monthsByKey.get(key) || { bars: [] };
    month.bars.push(bar);
    monthsByKey.set(key, month);
  });

  const months = [...monthsByKey.values()].filter((month) => month.bars.length > 0);
  const targets = months
    .map((month, index) => ({ month, previous: months[index - 1] }))
    .filter(({ previous }) => previous)
    .slice(-periodsBack);

  return targets.flatMap(({ month, previous }) => {
    const previousHigh = Math.max(...previous.bars.map((bar) => bar.high));
    const previousLow = Math.min(...previous.bars.map((bar) => bar.low));
    const currentOpen = month.bars[0]?.open;
    if (![previousHigh, previousLow, currentOpen].every(Number.isFinite)) return [];

    const pivot = (previousHigh + previousLow + 2 * currentOpen) / 4;
    const levels = {
      p: pivot,
      r1: 2 * pivot - previousLow,
      r2: pivot + previousHigh - previousLow,
      r3: previousHigh + 2 * (pivot - previousLow),
      r4: previousHigh + 3 * (pivot - previousLow),
      s1: 2 * pivot - previousHigh,
      s2: pivot - previousHigh + previousLow,
      s3: previousLow - 2 * (previousHigh - pivot),
      s4: previousLow - 3 * (previousHigh - pivot),
    };
    const startTime = month.bars[0].time;
    const endTime = getNextUtcMonthStartSeconds(startTime);

    return WOODIE_PIVOT_LEVELS.map(({ key, label }) => ({
      key: `${startTime}-${key}`,
      label,
      data: [
        { time: startTime, value: levels[key] },
        { time: endTime, value: levels[key] },
      ],
    }));
  });
}

function toMonthlyWoodiePivotsFromMonthlyBars(monthlyBars, chartBars, periodsBack) {
  const chartStartTime = chartBars[0]?.time;
  const chartEndTime = chartBars.at(-1)?.time;
  if (!Number.isFinite(chartStartTime) || !Number.isFinite(chartEndTime)) return [];

  const targets = monthlyBars
    .map((month, index) => ({ month, previous: monthlyBars[index - 1], next: monthlyBars[index + 1] }))
    .filter(({ previous, month }) => previous && month.time <= chartEndTime)
    .slice(-periodsBack);

  return targets.flatMap(({ month, previous, next }) => {
    const previousHigh = previous.high;
    const previousLow = previous.low;
    const currentOpen = month.open;
    if (![previousHigh, previousLow, currentOpen].every(Number.isFinite)) return [];

    const pivot = (previousHigh + previousLow + 2 * currentOpen) / 4;
    const levels = {
      p: pivot,
      r1: 2 * pivot - previousLow,
      r2: pivot + previousHigh - previousLow,
      r3: previousHigh + 2 * (pivot - previousLow),
      r4: previousHigh + 3 * (pivot - previousLow),
      s1: 2 * pivot - previousHigh,
      s2: pivot - previousHigh + previousLow,
      s3: previousLow - 2 * (previousHigh - pivot),
      s4: previousLow - 3 * (previousHigh - pivot),
    };
    const startTime = Math.max(month.time, chartStartTime);
    const endTime = next?.time ?? getNextUtcMonthStartSeconds(month.time);
    if (endTime <= startTime) return [];

    return WOODIE_PIVOT_LEVELS.map(({ key, label }) => ({
      key: `${month.time}-${key}`,
      label,
      data: [
        { time: startTime, value: levels[key] },
        { time: endTime, value: levels[key] },
      ],
    }));
  });
}

function toChartDailyTraditionalPivots(bars, periodsBack) {
  if (!Array.isArray(bars) || bars.length < 2) return [];

  const daysByKey = new Map();
  bars.forEach((bar) => {
    if (![bar?.time, bar?.open, bar?.high, bar?.low, bar?.close].every(Number.isFinite)) return;
    const date = new Date(bar.time * 1000);
    const key = date.getUTCFullYear() + "-" + date.getUTCMonth() + "-" + date.getUTCDate();
    const day = daysByKey.get(key) || { bars: [] };
    day.bars.push(bar);
    daysByKey.set(key, day);
  });

  const days = [...daysByKey.values()].filter((day) => day.bars.length > 0);
  const targets = days
    .map((day, index) => ({ day, previous: days[index - 1], next: days[index + 1] }))
    .filter(({ previous }) => previous)
    .slice(-periodsBack);

  return targets.flatMap(({ day, previous, next }) => {
    const previousHigh = Math.max(...previous.bars.map((bar) => bar.high));
    const previousLow = Math.min(...previous.bars.map((bar) => bar.low));
    const previousClose = previous.bars.at(-1)?.close;
    if (![previousHigh, previousLow, previousClose].every(Number.isFinite)) return [];

    const pivot = (previousHigh + previousLow + previousClose) / 3;
    const range = previousHigh - previousLow;
    const levels = {
      p: pivot,
      r1: 2 * pivot - previousLow,
      r2: pivot + range,
      r3: pivot + 2 * range,
      r4: pivot + 3 * range,
      s1: 2 * pivot - previousHigh,
      s2: pivot - range,
      s3: pivot - 2 * range,
      s4: pivot - 3 * range,
    };
    const startTime = day.bars[0].time;
    const endTime = next?.bars[0]?.time ?? getNextUtcDayStartSeconds(startTime);
    if (endTime <= startTime) return [];

    return WOODIE_PIVOT_LEVELS.map(({ key, label }) => ({
      key: startTime + "-" + key,
      label,
      data: [
        { time: startTime, value: levels[key] },
        { time: endTime, value: levels[key] },
      ],
    }));
  });
}

function getNextUtcDayStartSeconds(time) {
  if (!Number.isFinite(time)) return time;

  const date = new Date(time * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1) / 1000;
}

function getNextUtcMonthStartSeconds(time) {
  if (!Number.isFinite(time)) return time;

  const date = new Date(time * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000;
}

function toChartStochRsi(data, config) {
  if (!config || data.length === 0) return { k: [], d: [] };

  const closes = data.map((bar) => bar.close);
  const rsi = calculateWilderRsi(closes, config.rsiPeriod);
  const rawStoch = Array(data.length).fill(null);

  for (let index = config.stochPeriod - 1; index < rsi.length; index += 1) {
    const window = rsi.slice(index - config.stochPeriod + 1, index + 1);
    if (window.some((value) => !Number.isFinite(value))) continue;

    const lowest = Math.min(...window);
    const highest = Math.max(...window);
    rawStoch[index] = highest === lowest
      ? 50
      : ((rsi[index] - lowest) / (highest - lowest)) * 100;
  }

  const smoothK = calculateAlignedSma(rawStoch, config.smoothK);
  const smoothD = config.showD ? calculateAlignedSma(smoothK, config.smoothD) : [];
  const toLine = (values) => values.flatMap((value, index) => (
    Number.isFinite(value) ? [{ time: data[index].time, value }] : []
  ));

  return {
    k: toLine(smoothK),
    d: toLine(smoothD),
  };
}

function calculateWilderRsi(values, period) {
  const result = Array(values.length).fill(null);
  if (values.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let index = 1; index <= period; index += 1) {
    const change = values[index] - values[index - 1];
    gainSum += Math.max(change, 0);
    lossSum += Math.max(-change, 0);
  }

  let averageGain = gainSum / period;
  let averageLoss = lossSum / period;
  result[period] = toRsiValue(averageGain, averageLoss);

  for (let index = period + 1; index < values.length; index += 1) {
    const change = values[index] - values[index - 1];
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    averageGain = ((averageGain * (period - 1)) + gain) / period;
    averageLoss = ((averageLoss * (period - 1)) + loss) / period;
    result[index] = toRsiValue(averageGain, averageLoss);
  }

  return result;
}

function toRsiValue(averageGain, averageLoss) {
  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
  if (averageGain === 0) return 0;
  return 100 - (100 / (1 + (averageGain / averageLoss)));
}

function calculateAlignedSma(values, period) {
  const result = Array(values.length).fill(null);
  const window = [];
  let sum = 0;

  values.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      window.length = 0;
      sum = 0;
      return;
    }

    window.push(value);
    sum += value;
    if (window.length > period) sum -= window.shift();
    if (window.length === period) result[index] = sum / period;
  });

  return result;
}

function trimRenderableChartData(data, config, isCompact) {
  if (isHighFrequencyChart(config)) {
    return data.length <= HIGH_FREQUENCY_VISIBLE_BARS ? data : data.slice(-HIGH_FREQUENCY_VISIBLE_BARS);
  }

  const renderableLimit = isCompact
    ? Math.max(MOBILE_RENDERABLE_BARS, getChartVisibleBars(config) * 3)
    : Math.max(DESKTOP_RENDERABLE_BARS, getChartVisibleBars(config) * 4);
  if (data.length > renderableLimit) return data.slice(-renderableLimit);
  return data;
}

function clipBandLines(lines, chartData) {
  if (!lines || !chartData.length) return lines;

  return {
    upper: clipLineData(lines.upper, chartData),
    middle: clipLineData(lines.middle, chartData),
    lower: clipLineData(lines.lower, chartData),
  };
}

function clipLineData(lineData, chartData) {
  if (!Array.isArray(lineData) || lineData.length === 0 || !chartData.length) return [];

  const fromTime = chartData[0].time;
  const toTime = chartData.at(-1).time + getVisibleIntervalSeconds(chartData) * getLineForwardPadding(lineData, chartData);
  return lineData.filter((point) => point.time >= fromTime && point.time <= toTime);
}

function getVisibleIntervalSeconds(chartData) {
  if (chartData.length < 2) return 1;
  return Math.max(1, chartData.at(-1).time - chartData.at(-2).time);
}

function getLineForwardPadding(lineData, chartData) {
  const lastLineTime = lineData.at(-1)?.time;
  const lastChartTime = chartData.at(-1)?.time;
  if (!Number.isFinite(lastLineTime) || !Number.isFinite(lastChartTime) || lastLineTime <= lastChartTime) return 5;
  return Math.ceil((lastLineTime - lastChartTime) / getVisibleIntervalSeconds(chartData)) + 5;
}

function isOneMinuteCandleChart(config) {
  return config?.id === "candles-1m";
}

function isHighFrequencyChart(config) {
  return config?.interval === "1s";
}

function getChartRenderInterval(config, isCompact) {
  if (isHighFrequencyChart(config)) return HIGH_FREQUENCY_RENDER_INTERVAL_MS;
  return isCompact ? MOBILE_RENDER_INTERVAL_MS : DESKTOP_RENDER_INTERVAL_MS;
}

function getInitialBtcHistoryLimit(config, maxHistoryLimit) {
  if (!Number.isFinite(maxHistoryLimit) || maxHistoryLimit <= 0) return 1000;
  if (config?.type === "renko") return maxHistoryLimit;
  if (maxHistoryLimit <= INITIAL_CANDLE_HISTORY_LIMIT) return maxHistoryLimit;
  return Math.min(maxHistoryLimit, INITIAL_CANDLE_HISTORY_LIMIT);
}

function syncSeriesData(series, data, syncMap, key, incremental = false) {
  if (!series) return;

  const cleanData = Array.isArray(data) ? data.filter((point) => (
    Number.isFinite(point?.time) && Number.isFinite(point.value ?? point.close)
  )) : [];
  const firstTime = cleanData[0]?.time;
  const lastTime = cleanData.at(-1)?.time;
  const previous = syncMap.get(key);
  const shouldReset = (
    !incremental ||
    !previous ||
    cleanData.length === 0 ||
    !Number.isFinite(firstTime) ||
    !Number.isFinite(lastTime) ||
    firstTime < previous.firstTime ||
    lastTime < previous.lastTime ||
    cleanData.length < Math.min(previous.length, HIGH_FREQUENCY_VISIBLE_BARS) * 0.5
  );

  if (shouldReset) {
    series.setData(cleanData);
    syncMap.set(key, {
      firstTime: Number.isFinite(firstTime) ? firstTime : 0,
      lastTime: Number.isFinite(lastTime) ? lastTime : 0,
      length: cleanData.length,
    });
    return;
  }

  let startIndex = cleanData.findIndex((point) => point.time >= previous.lastTime);
  if (startIndex === -1) {
    startIndex = Math.max(0, cleanData.length - 1);
  }

  for (let index = startIndex; index < cleanData.length; index += 1) {
    series.update(cleanData[index]);
  }

  syncMap.set(key, {
    firstTime,
    lastTime,
    length: Math.max(previous.length, cleanData.length),
  });
}

function BollingerBandFill({ chart, chartMeta, lower, series, upper }) {
  if (!chart || !series || !Array.isArray(upper) || !Array.isArray(lower) || upper.length === 0 || lower.length === 0) {
    return null;
  }

  const lowerByTime = new Map(lower.map((point) => [point.time, point.value]));
  const paneWidth = getPricePaneWidth(chart);
  const points = upper
    .map((upperPoint) => {
      const lowerValue = lowerByTime.get(upperPoint.time);
      if (!Number.isFinite(upperPoint.value) || !Number.isFinite(lowerValue)) return null;

      const x = pointToCoordinate({ time: upperPoint.time }, chart, chartMeta);
      const upperY = series.priceToCoordinate(upperPoint.value);
      const lowerY = series.priceToCoordinate(lowerValue);
      if (!Number.isFinite(x) || !Number.isFinite(upperY) || !Number.isFinite(lowerY)) return null;
      if (Number.isFinite(paneWidth) && (x < -24 || x > paneWidth + 24)) return null;

      return {
        lower: `${x.toFixed(1)},${lowerY.toFixed(1)}`,
        upper: `${x.toFixed(1)},${upperY.toFixed(1)}`,
      };
    })
    .filter(Boolean);

  if (points.length < 2) return null;

  const polygonPoints = [
    ...points.map((point) => point.upper),
    ...[...points].reverse().map((point) => point.lower),
  ].join(" ");

  return <polygon className="bb-fill-zone" points={polygonPoints} />;
}

function createPivotOverlay(chart, series, compact, color) {
  const overlay = {
    lines: [],
    meta: null,
    draw(target) {
      target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
        context.font = compact ? "700 9px sans-serif" : "700 11px sans-serif";
        context.fillStyle = color;
        for (const { data, label } of overlay.lines) {
          const left = pointToCoordinate(data[0], chart, overlay.meta);
          const right = pointToCoordinate(data.at(-1), chart, overlay.meta);
          const y = series.priceToCoordinate(data[0].value);
          if (![left, right, y].every(Number.isFinite) || right < 0 || left > width || y < 0 || y > height) continue;
          const x = Math.min(right + 5, width - 26);
          context.fillRect(left, Math.round(y), right - left, 1);
          context.strokeStyle = "#101319";
          context.lineWidth = 3;
          context.strokeText(label, x, y - 5);
          context.fillText(label, x, y - 5);
        }
      });
    },
    renderer: () => overlay,
    paneViews: () => [overlay],
  };
  return overlay;
}


function createRenkoAlertOverlay(series) {
  const overlay = {
    signal: null,
    paneViews: () => [overlay],
    renderer: () => overlay,
    zOrder: () => "top",
    draw(target) {
      const middle = overlay.signal;
      if (!Number.isFinite(middle)) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
        const offset = 0.0022;
        const stopOffset = 0.0046;
        const levels = [
          { side: "STOP SHORT", price: middle * (1 + stopOffset), color: "#1d4ed8" },
          { side: "LONG", price: middle * (1 + offset), color: "#087650" },
          { side: "SHORT", price: middle * (1 - offset), color: "#be3446" },
          { side: "STOP LONG", price: middle * (1 - stopOffset), color: "#1d4ed8" },
        ].map(level => ({ ...level, y: series.priceToCoordinate(level.price) }));
        if (levels.some(level => !Number.isFinite(level.y))) return;

        // Keep labels apart while anchoring each guide to its actual price.
        const gap = Math.min(26, (height - 24) / (levels.length - 1));
        let nextCenter = 12;
        ctx.font = "bold 12px sans-serif";
        levels.forEach(({ side, price, color, y }, index) => {
          const bottom = height - 12 - gap * (levels.length - 1 - index);
          const center = Math.max(nextCenter, Math.min(y, bottom));
          nextCenter = center + gap;
          const arrow = y < 0 ? "\u2191 " : y > height ? "\u2193 " : "";
          const label = arrow + side + " em " + formatPrice(price);
          const w = ctx.measureText(label).width + 16;
          const x = Math.max(4, width - w - 10);
          ctx.fillStyle = ctx.strokeStyle = color;
          if (!arrow) {
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(Math.max(0, x - 65), y);
            ctx.lineTo(x - 12, y);
            ctx.lineTo(x, center);
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.roundRect(x, center - 11, w, 22, 4);
          ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.fillText(label, x + 8, center + 4);
        });
      });
    },
  };
  return overlay;
}


function toChartBandLinesFromBars(data, period = BTC_BB_PERIOD, multiplier = BTC_BB_MULTIPLIER) {
  const bars = Array.isArray(data) ? data.filter(bar => !bar.projected) : [];
  if (bars.length < period) {
    return { upper: [], middle: [], lower: [] };
  }

  const upper = [];
  const middle = [];
  const lower = [];
  let sum = 0;
  let squaredSum = 0;

  bars.forEach((bar, index) => {
    const close = Number.isFinite(bar.close) ? bar.close : 0;
    sum += close;
    squaredSum += close * close;

    if (index >= period) {
      const removedClose = Number.isFinite(bars[index - period]?.close) ? bars[index - period].close : 0;
      sum -= removedClose;
      squaredSum -= removedClose * removedClose;
    }

    if (index < period - 1) return;

    const basis = sum / period;
    const variance = Math.max(0, squaredSum / period - basis * basis);
    const deviation = Math.sqrt(variance) * multiplier;
    const time = bar.time;
    upper.push({ time, value: basis + deviation });
    middle.push({ time, value: basis });
    lower.push({ time, value: basis - deviation });
  });

  return { upper, middle, lower };
}

function toChartLineEma(bars, period) {
  const ema = calculateEMA(
    bars.map((bar) => bar.close),
    period
  );

  return bars
    .map((bar, index) => ({
      time: bar.time,
      value: ema[index],
    }))
    .filter((item) => Number.isFinite(item.value));
}

function toChartLineEmaOffset(bars, period, offset = 0, fallbackSeconds = 60) {
  const line = toChartLineEma(bars, period);
  if (!offset || line.length === 0) return line;

  const intervalSeconds = getBarIntervalSeconds(bars, fallbackSeconds);
  return line.map((point, index) => ({
    time: line[index + offset]?.time ?? point.time + offset * intervalSeconds,
    value: point.value,
  })).filter((item) => Number.isFinite(item?.time) && Number.isFinite(item.value));
}

function toChartLineMaOffset(bars, period, offset = 0, fallbackSeconds = 60) {
  if (!Array.isArray(bars) || bars.length < period) return [];

  const intervalSeconds = getBarIntervalSeconds(bars, fallbackSeconds);
  const points = [];
  let sum = 0;

  bars.forEach((bar, index) => {
    const close = Number.isFinite(bar.close) ? bar.close : 0;
    sum += close;

    if (index >= period) {
      const removedClose = Number.isFinite(bars[index - period]?.close) ? bars[index - period].close : 0;
      sum -= removedClose;
    }

    if (index < period - 1) return;

    const targetBar = bars[index + offset];
    points.push({
      time: targetBar?.time ?? bar.time + offset * intervalSeconds,
      value: sum / period,
    });
  });

  return points.filter((item) => Number.isFinite(item?.time) && Number.isFinite(item.value));
}

function toChartLineLsma(bars, period) {
  if (!Array.isArray(bars) || bars.length < period) return [];

  const points = [];
  const sumX = (period * (period - 1)) / 2;
  const sumX2 = ((period - 1) * period * (2 * period - 1)) / 6;
  const denominator = period * sumX2 - sumX * sumX;
  let sumY = 0;
  let sumXY = 0;

  for (let index = 0; index < bars.length; index += 1) {
    const close = Number.isFinite(bars[index]?.close) ? bars[index].close : 0;

    if (index < period) {
      sumY += close;
      sumXY += index * close;
    } else {
      const removedClose = Number.isFinite(bars[index - period]?.close) ? bars[index - period].close : 0;
      sumXY = sumXY - (sumY - removedClose) + (period - 1) * close;
      sumY = sumY - removedClose + close;
    }

    if (index < period - 1 || denominator === 0) continue;

    const slope = (period * sumXY - sumX * sumY) / denominator;
    const intercept = (sumY - slope * sumX) / period;
    points.push({
      time: bars[index].time,
      value: intercept + slope * (period - 1),
    });
  }

  return points.filter((item) => Number.isFinite(item?.time) && Number.isFinite(item.value));
}

function getBarIntervalSeconds(bars, fallbackSeconds) {
  const first = bars.find((bar) => Number.isFinite(bar?.time));
  if (!first) return fallbackSeconds;
  const second = bars.find((bar) => Number.isFinite(bar?.time) && bar.time > first.time);
  return second ? second.time - first.time : fallbackSeconds;
}

function toChartLineVwma(bars, period) {
  if (!Array.isArray(bars) || bars.length < period) return [];

  const points = [];
  let priceVolumeSum = 0;
  let volumeSum = 0;

  bars.forEach((bar, index) => {
    const volume = Number.isFinite(bar.volume) ? bar.volume : 0;
    const close = Number.isFinite(bar.close) ? bar.close : 0;
    priceVolumeSum += close * volume;
    volumeSum += volume;

    if (index >= period) {
      const removed = bars[index - period];
      const removedVolume = Number.isFinite(removed?.volume) ? removed.volume : 0;
      const removedClose = Number.isFinite(removed?.close) ? removed.close : 0;
      priceVolumeSum -= removedClose * removedVolume;
      volumeSum -= removedVolume;
    }

    if (index < period - 1 || !volumeSum) return;

    points.push({
      time: bar.time,
      value: priceVolumeSum / volumeSum,
    });
  });

  return points;
}

// Reproject only drawings during gestures, without rebuilding the Renko band or indicators.
function LiveDrawings({ chart, enabled, children }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!chart || !enabled) return;
    const scale = chart.timeScale();
    let frame = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        redraw(value => value + 1);
      });
    };
    const drag = event => {
      if (event.buttons || event.type === "touchmove") schedule();
    };
    scale.subscribeVisibleLogicalRangeChange(schedule);
    window.addEventListener("pointermove", drag, true);
    window.addEventListener("touchmove", drag, { capture: true, passive: true });
    window.addEventListener("wheel", schedule, { capture: true, passive: true });
    return () => {
      scale.unsubscribeVisibleLogicalRangeChange(schedule);
      window.removeEventListener("pointermove", drag, true);
      window.removeEventListener("touchmove", drag, true);
      window.removeEventListener("wheel", schedule, true);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [chart, enabled]);
  return children();
}

function DrawingLayer({ drawing, chart, series, chartMeta, draft, selected, onEdit }) {
  const start = toScreenPoint(drawing.start, chart, series, chartMeta);
  const end = toScreenPoint(drawing.end, chart, series, chartMeta);
  if (!start || !end) return null;

  if (drawing.type === TOOLS.rectangle) {
    return <Rectangle drawing={drawing} start={start} end={end} draft={draft} selected={selected}
      onEdit={onEdit} readPoint={event => readChartPoint(event, event.currentTarget.ownerSVGElement, chart, series, chartMeta)} />;
  }
  const color = drawing.type === TOOLS.ruler ? "#6bb4ff" : "#f6c85f";
  const label = drawing.type === TOOLS.ruler ? buildRulerLabel(drawing.start, drawing.end, chartMeta) : null;
  const midX = (start.x + end.x) / 2;
  const midY = (start.y + end.y) / 2;

  return (
    <g opacity={draft ? 0.72 : 1} className={selected ? "drawing-layer selected" : "drawing-layer"}>
      {selected ? (
        <line
          x1={start.x}
          y1={start.y}
          x2={end.x}
          y2={end.y}
          stroke={color}
          strokeWidth={8}
          strokeLinecap="round"
          strokeOpacity={0.18}
        />
      ) : null}
      <line
        x1={start.x}
        y1={start.y}
        x2={end.x}
        y2={end.y}
        stroke={color}
        strokeWidth={selected ? 3 : 2}
        strokeDasharray={drawing.type === TOOLS.ruler ? "6 5" : "0"}
        strokeLinecap="round"
      />
      <circle
        cx={start.x}
        cy={start.y}
        r={selected ? 5 : 4}
        fill={color}
        stroke={selected ? "#ffffff" : "transparent"}
        strokeWidth={selected ? 1.5 : 0}
      />
      <circle
        cx={end.x}
        cy={end.y}
        r={selected ? 5 : 4}
        fill={color}
        stroke={selected ? "#ffffff" : "transparent"}
        strokeWidth={selected ? 1.5 : 0}
      />
      {drawing.type === TOOLS.ruler ? (
        <>
          <line x1={start.x} y1={start.y} x2={end.x} y2={start.y} stroke={color} strokeWidth={1} opacity={0.45} />
          <line x1={end.x} y1={start.y} x2={end.x} y2={end.y} stroke={color} strokeWidth={1} opacity={0.45} />
          <foreignObject x={Math.min(Math.max(midX - 80, 8), 9999)} y={Math.max(midY - 28, 8)} width="160" height="54">
            <div className="ruler-label">{label}</div>
          </foreignObject>
        </>
      ) : null}
    </g>
  );
}

function readChartPoint(event, overlay, chart, series, chartMeta) {
  if (!overlay || !chart || !series) return null;

  const screenPoint = readScreenPoint(event, overlay);
  if (!screenPoint) return null;

  const { x, y } = screenPoint;
  const timeScale = chart.timeScale();
  const logical = timeScale.coordinateToLogical(x);
  const rawTime = typeof timeScale.coordinateToTime === "function" ? normalizeChartTime(timeScale.coordinateToTime(x)) : null;
  const price = series.coordinateToPrice(y);

  if (logical == null || !Number.isFinite(price)) return null;
  return { x, y, logical, time: resolveDrawingPointTime(logical, rawTime, chartMeta), price };
}

function readScreenPoint(event, overlay) {
  if (!overlay) return null;

  const rect = overlay.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

function toScreenPoint(point, chart, series, chartMeta) {
  if (!point || !chart || !series) return null;

  const x = pointToCoordinate(point, chart, chartMeta);
  const y = series.priceToCoordinate(point.price);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  return { x, y };
}

function getPointDistance(start, end) {
  return Math.hypot((end?.x || 0) - (start?.x || 0), (end?.y || 0) - (start?.y || 0));
}

function findNearestDrawing(point, drawings, chart, series, chartMeta) {
  if (!point || !drawings.length || !chart || !series) return null;

  let nearest = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  const hitRadius = 14;

  for (const drawing of drawings) {
    const start = toScreenPoint(drawing.start, chart, series, chartMeta);
    const end = toScreenPoint(drawing.end, chart, series, chartMeta);
    if (!start || !end) continue;

    const distance = drawing.type === TOOLS.rectangle
      ? borderDistance(point, start, end)
      : getDistanceToSegment(point, start, end);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = drawing;
    }
  }

  return nearestDistance <= hitRadius ? nearest : null;
}

function getDistanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;

  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);

  const rawT = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
  const t = Math.max(0, Math.min(1, rawT));
  const projection = {
    x: start.x + t * dx,
    y: start.y + t * dy,
  };

  return Math.hypot(point.x - projection.x, point.y - projection.y);
}

function buildRulerLabel(start, end, chartMeta) {
  const priceChange = end.price - start.price;
  const percent = start.price ? (priceChange / start.price) * 100 : 0;
  const bars = Math.round(pointToLogical(end, chartMeta) - pointToLogical(start, chartMeta));
  const direction = priceChange >= 0 ? "+" : "";
  const unit = chartMeta?.unit || "barras";

  return `${direction}${percent.toFixed(2)}% | ${direction}${formatIndicator(priceChange)} | ${bars} ${unit}`;
}

function buildChartMeta(data, fallbackIntervalSeconds, unit) {
  const first = data?.[0];
  const second = data?.[1];
  if (!first?.time) return null;

  const firstTime = first.time;
  const secondTime = second?.time || null;
  const intervalSeconds = secondTime && secondTime > firstTime ? secondTime - firstTime : fallbackIntervalSeconds;
  const dataTimes = data.map((item) => item.time).filter(Number.isFinite);

  return { firstTime, intervalSeconds, unit, dataTimes };
}

function logicalToTime(logical, chartMeta) {
  if (!chartMeta || !Number.isFinite(logical)) return null;
  return chartMeta.firstTime + logical * chartMeta.intervalSeconds;
}

function resolveDrawingPointTime(logical, rawTime, chartMeta) {
  if (Array.isArray(chartMeta?.dataTimes) && chartMeta.dataTimes.length > 0 && Number.isFinite(logical)) {
    const lastLogical = chartMeta.dataTimes.length - 1;
    if (logical < 0 || logical > lastLogical) {
      return logicalToTime(logical, chartMeta);
    }
  }

  return Number.isFinite(rawTime) ? rawTime : logicalToTime(logical, chartMeta);
}

function pointToLogical(point, chartMeta) {
  const logical = Number.isFinite(point?.logical) ? Number(point.logical) : null;

  if (Number.isFinite(point?.time) && Array.isArray(chartMeta?.dataTimes) && chartMeta.dataTimes.length > 0) {
    if ((logical < 0 || logical > chartMeta.dataTimes.length - 1) && Number.isFinite(logical)) return logical;

    const firstTime = chartMeta.dataTimes[0];
    const lastTime = chartMeta.dataTimes.at(-1);
    if (point.time < firstTime || point.time > lastTime) {
      if (Number.isFinite(logical)) return logical;
      if (chartMeta.intervalSeconds) return (point.time - chartMeta.firstTime) / chartMeta.intervalSeconds;
    }
    return timeToNearestLogical(point.time, chartMeta.dataTimes);
  }

  if (Number.isFinite(point?.time) && chartMeta?.intervalSeconds) {
    return (point.time - chartMeta.firstTime) / chartMeta.intervalSeconds;
  }

  return logical;
}

function pointToCoordinate(point, chart, chartMeta) {
  const logical = pointToLogical(point, chartMeta);
  if (Array.isArray(chartMeta?.dataTimes) && Number.isFinite(logical) && (logical < 0 || logical > chartMeta.dataTimes.length - 1)) {
    return chart.timeScale().logicalToCoordinate(logical);
  }

  if (Number.isFinite(point?.time)) {
    const timeScale = chart.timeScale();
    const timeCoordinate = typeof timeScale.timeToCoordinate === "function" ? timeScale.timeToCoordinate(point.time) : null;
    if (Number.isFinite(timeCoordinate)) return timeCoordinate;
  }

  if (!Number.isFinite(logical)) return null;
  return chart.timeScale().logicalToCoordinate(logical);
}

function normalizeChartTime(time) {
  if (typeof time === "number") return time;
  if (time && typeof time === "object" && Number.isFinite(time.year) && Number.isFinite(time.month) && Number.isFinite(time.day)) {
    return Date.UTC(time.year, time.month - 1, time.day) / 1000;
  }
  return null;
}

function timeToNearestLogical(time, dataTimes) {
  if (!Number.isFinite(time)) return null;
  if (time <= dataTimes[0]) return 0;
  if (time >= dataTimes.at(-1)) return dataTimes.length - 1;

  let low = 0;
  let high = dataTimes.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const current = dataTimes[mid];
    if (current === time) return mid;
    if (current < time) low = mid + 1;
    else high = mid - 1;
  }

  const before = Math.max(0, low - 1);
  const after = Math.min(dataTimes.length - 1, low);
  return Math.abs(dataTimes[before] - time) <= Math.abs(dataTimes[after] - time) ? before : after;
}

function getPricePaneHeight(chart) {
  try {
    return chart?.paneSize(0)?.height ?? null;
  } catch {
    return null;
  }
}

function getPricePaneWidth(chart) {
  try {
    return chart?.paneSize(0)?.width ?? null;
  } catch {
    return null;
  }
}

function readStoredQuadDrawings(chartId) {
  try {
    const raw = window.localStorage.getItem(QUAD_DRAWINGS_STORAGE_KEY);
    const parsed = JSON.parse(raw || "{}");
    const stored = parsed?.[chartId];
    if (!Array.isArray(stored)) return [];
    return stored.filter(isValidDrawing);
  } catch {
    return [];
  }
}

function writeStoredQuadDrawings(chartId, drawings) {
  try {
    const raw = window.localStorage.getItem(QUAD_DRAWINGS_STORAGE_KEY);
    const parsed = JSON.parse(raw || "{}");
    const next = { ...parsed };
    const cleanDrawings = drawings.map(sanitizeDrawing).filter(Boolean);

    if (cleanDrawings.length > 0) {
      next[chartId] = cleanDrawings;
    } else {
      delete next[chartId];
    }

    window.localStorage.setItem(QUAD_DRAWINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage can fail in private modes; drawing still works for the open session.
  }
}

function isValidDrawing(drawing) {
  return (
    drawing &&
    (drawing.type === TOOLS.trend || drawing.type === TOOLS.ruler || drawing.type === TOOLS.rectangle) &&
    isValidDrawingPoint(drawing.start) &&
    isValidDrawingPoint(drawing.end)
  );
}

function isValidDrawingPoint(point) {
  return point && (Number.isFinite(point.time) || Number.isFinite(point.logical)) && Number.isFinite(point.price);
}

function sanitizeDrawing(drawing) {
  if (!isValidDrawing(drawing)) return null;

  return {
    id: typeof drawing.id === "string" ? drawing.id : `${drawing.type}-${Date.now()}`,
    type: drawing.type,
    start: sanitizeDrawingPoint(drawing.start),
    end: sanitizeDrawingPoint(drawing.end),
  };
}

function sanitizeDrawingPoint(point) {
  const cleanPoint = {
    price: Number(point.price),
  };

  if (Number.isFinite(point.time)) {
    cleanPoint.time = Number(point.time);
  }

  if (Number.isFinite(point.logical)) {
    cleanPoint.logical = Number(point.logical);
  }

  return cleanPoint;
}

function showRecentBars(chart, visibleBars, totalBars, rightOffset = 5) {
  if (!chart || !totalBars) return;
  chart.timeScale().setVisibleLogicalRange({
    from: Math.max(0, totalBars - visibleBars),
    to: totalBars + rightOffset,
  });
}

function formatCompactPriceScale(price) {
  if (!Number.isFinite(price)) return "";
  const abs = Math.abs(price);
  if (abs >= 1000) {
    const sign = price < 0 ? "-" : "";
    return `${sign}${String(Math.round(abs)).slice(0, 3)}`;
  }
  if (abs >= 100) return price.toFixed(1);
  if (abs >= 1) return price.toFixed(2);
  return price.toPrecision(2);
}

function formatTickTime(time) {
  const timestamp = typeof time === "number" ? time : null;
  if (!Number.isFinite(timestamp)) return "";

  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp * 1000));
}

function getPalette(theme) {
  if (theme === "light") {
    return {
      background: "#ffffff",
      lsma: "#475569",
      text: "#617086",
      grid: "rgba(24, 35, 54, 0.08)",
      border: "rgba(24, 35, 54, 0.14)",
      upperBand: "#d8902d",
      middleBand: "rgba(81, 103, 135, 0.62)",
      lowerBand: "#268f6c",
      ema: "#2f8be8",
      vwma: "#c28a18",
    };
  }

  return {
    background: "#17212b",
    lsma: BTC_LSMA_COLOR,
    text: "#a8b3c7",
    grid: "rgba(255, 255, 255, 0.055)",
    border: "rgba(255, 255, 255, 0.12)",
    upperBand: "#f6c85f",
    middleBand: "rgba(168, 179, 199, 0.52)",
    lowerBand: "#62d992",
    ema: "#6bb4ff",
    vwma: "#f6c85f",
  };
}

function useMediaQuery(query) {
  const readMatch = () => {
    if (typeof window === "undefined") return false;
    return window.matchMedia(query).matches;
  };

  const [matches, setMatches] = useState(readMatch);

  useEffect(() => {
    const mediaQuery = window.matchMedia(query);
    const handleChange = () => setMatches(mediaQuery.matches);

    handleChange();
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }

    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, [query]);

  return matches;
}
