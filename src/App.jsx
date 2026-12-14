import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Clock3,
  Filter,
  RefreshCcw,
  Search,
  SlidersHorizontal,
  Moon,
  Star,
  Sun,
  TrendingUp,
  TrendingDown,
  Wifi,
  X,
} from "lucide-react";
import CryptoChart from "./CryptoChart";
import BtcQuadView from "./BtcQuadView";
import {
  buildSocketUrl,
  ALT_CHART_INITIAL_HISTORY_LIMIT,
  ALT_CHART_INTERVALS,
  DEFAULT_ALT_CHART_TIMEFRAME,
  DEFAULT_FILTERS,
  fetchCandles,
  formatClock,
  formatPercent,
  formatPrice,
  mergeLiveCandle,
  scanMarket,
  usesPollingMarketData,
} from "./market";
import "./App.css";

const REFRESH_INTERVAL_MS = 900_000;
const FAVORITES_STORAGE_KEY = "ricxz.cryptoFavorites";
const THEME_STORAGE_KEY = "ricxz.theme";
const BTC_CHART_SYMBOL = "BTCUSDT";
const CHART_MODES = {
  btc: "btc",
  alt: "alt",
};
const ALT_CHART_TIMEFRAME_OPTIONS = [
  { value: "1h", label: "1H" },
  { value: "5m", label: "5m" },
  { value: "1m", label: "1m" },
];

export default function App() {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [results, setResults] = useState([]);
  const [query, setQuery] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState("");
  const [chartSymbol, setChartSymbol] = useState(BTC_CHART_SYMBOL);
  const [chartMode, setChartMode] = useState(CHART_MODES.btc);
  const [btcInterval, setBtcInterval] = useState("15m");
  const [altChartTimeframe, setAltChartTimeframe] = useState(DEFAULT_ALT_CHART_TIMEFRAME);
  const [chartCandles, setChartCandles] = useState({});
  const [altMonthlyCandles, setAltMonthlyCandles] = useState([]);
  const [favoriteSymbols, setFavoriteSymbols] = useState(readStoredFavorites);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [theme, setTheme] = useState(readStoredTheme);
  const [chartOverlayOpen, setChartOverlayOpen] = useState(false);
  const [btcQuadOpen, setBtcQuadOpen] = useState(false);
  const isCompactLayout = useMediaQuery("(max-width: 820px)");
  const [scanState, setScanState] = useState("idle");
  const [progress, setProgress] = useState({ checked: 0, total: 0 });
  const [lastScan, setLastScan] = useState(null);
  const [error, setError] = useState("");
  const [liveStatus, setLiveStatus] = useState({});
  const [chartError, setChartError] = useState({});
  const scanAbortRef = useRef(null);
  const chartRequestRef = useRef(0);

  const selectSymbol = useCallback((symbol) => {
    setSelectedSymbol(symbol);
    setChartMode(CHART_MODES.alt);
    setChartSymbol(symbol);
    setAltMonthlyCandles([]);
    setChartError({});
    setLiveStatus({});
    if (isCompactLayout) {
      setChartOverlayOpen(true);
    }
  }, [isCompactLayout]);

  const toggleFavorite = useCallback((symbol) => {
    const normalizedSymbol = normalizeFavoriteSymbol(symbol);
    if (!normalizedSymbol) return;

    setFavoriteSymbols((current) => {
      const normalizedCurrent = normalizeFavoriteSymbols(current);
      if (normalizedCurrent.includes(normalizedSymbol)) {
        return normalizedCurrent.filter((item) => item !== normalizedSymbol);
      }
      return [...normalizedCurrent, normalizedSymbol].sort();
    });
  }, []);

  const runScan = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanState("loading");
    setError("");
    setProgress({ checked: 0, total: 0 });

    try {
      const signals = await scanMarket(filters, controller.signal, setProgress);
      setResults(signals);
      setLastScan(Date.now());
      setScanState("success");

      setSelectedSymbol((current) => {
        if (current && signals.some((item) => item.symbol === current)) return current;
        return signals[0]?.symbol || current || "";
      });
    } catch (scanError) {
      if (controller.signal.aborted) return;
      setScanState("error");
      setError(scanError?.message || "Falha ao buscar dados de mercado.");
    }
  }, [filters]);

  useEffect(() => {
    queueMicrotask(runScan);
    return () => scanAbortRef.current?.abort();
  }, [runScan]);

  useEffect(() => {
    if (!filters.autoRefresh) return undefined;
    const timer = window.setInterval(runScan, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [filters.autoRefresh, runScan]);

  useEffect(() => {
    writeLocalStorage(FAVORITES_STORAGE_KEY, JSON.stringify(favoriteSymbols));
  }, [favoriteSymbols]);

  useEffect(() => {
    writeLocalStorage(THEME_STORAGE_KEY, theme);
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!chartSymbol || chartMode === CHART_MODES.btc) return undefined;

    const controller = new AbortController();
    const sockets = [];
    const pollTimers = [];
    const requestId = chartRequestRef.current + 1;
    chartRequestRef.current = requestId;
    const targetSymbol = chartSymbol;

    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setChartCandles({});
        setAltMonthlyCandles([]);
        setLiveStatus(Object.fromEntries([altChartTimeframe].map((timeframe) => [timeframe, "loading"])));
        setChartError({});
      }
    });

    fetchCandlesWithRetry(targetSymbol, controller.signal, 8, "1M")
      .then((monthlyCandles) => {
        if (controller.signal.aborted || chartRequestRef.current !== requestId) return;
        setAltMonthlyCandles(monthlyCandles);
      })
      .catch(() => {
        if (controller.signal.aborted || chartRequestRef.current !== requestId) return;
        setAltMonthlyCandles([]);
      });

    [altChartTimeframe].forEach((timeframe) => {
      const timeframeConfig = ALT_CHART_INTERVALS[timeframe] || ALT_CHART_INTERVALS[DEFAULT_ALT_CHART_TIMEFRAME];
      const targetInterval = timeframeConfig.interval;
      const targetLimit = timeframeConfig.historyLimit;
      const initialLimit = Math.min(targetLimit, ALT_CHART_INITIAL_HISTORY_LIMIT);

      fetchCandlesWithRetry(targetSymbol, controller.signal, initialLimit, targetInterval)
        .then((nextCandles) => {
          if (controller.signal.aborted || chartRequestRef.current !== requestId) return;
          setChartCandles((current) => ({ ...current, [timeframe]: nextCandles }));
          setChartError((current) => ({ ...current, [timeframe]: "" }));

          if (initialLimit < targetLimit) {
            fetchCandlesWithRetry(targetSymbol, controller.signal, targetLimit, targetInterval)
              .then((fullCandles) => {
                if (controller.signal.aborted || chartRequestRef.current !== requestId) return;
                setChartCandles((current) => ({
                  ...current,
                  [timeframe]: mergeFetchedCandles(current[timeframe] || [], fullCandles, targetLimit),
                }));
              })
              .catch(() => {
                // The initial chart is already usable; keep it on screen if deep history fails.
              });
          }

          if (usesPollingMarketData(targetSymbol)) {
            setLiveStatus((current) => ({ ...current, [timeframe]: "online" }));
            const pollTimer = window.setInterval(async () => {
              try {
                const recentCandles = await fetchCandles(targetSymbol, 2, controller.signal, targetInterval);
                if (controller.signal.aborted || chartRequestRef.current !== requestId) return;
                setChartCandles((current) => ({
                  ...current,
                  [timeframe]: mergeFetchedCandles(current[timeframe] || [], recentCandles, targetLimit),
                }));
              } catch {
                if (!controller.signal.aborted && chartRequestRef.current === requestId) {
                  setLiveStatus((current) => ({ ...current, [timeframe]: "offline" }));
                }
              }
            }, 15_000);
            pollTimers.push(pollTimer);
            return;
          }

          const socket = new WebSocket(buildSocketUrl(targetSymbol, targetInterval));
          sockets.push(socket);
          socket.onopen = () => {
            if (!controller.signal.aborted && chartRequestRef.current === requestId) {
              setLiveStatus((current) => ({ ...current, [timeframe]: "online" }));
            }
          };
          socket.onmessage = (event) => {
            try {
              const payload = JSON.parse(event.data);
              if (controller.signal.aborted || chartRequestRef.current !== requestId || payload?.s !== targetSymbol) return;
              setChartCandles((current) => ({
                ...current,
                [timeframe]: mergeLiveCandle(current[timeframe] || [], payload, targetLimit),
              }));
            } catch {
              if (!controller.signal.aborted && chartRequestRef.current === requestId) {
                setLiveStatus((current) => ({ ...current, [timeframe]: "offline" }));
              }
            }
          };
          socket.onerror = () => {
            if (!controller.signal.aborted && chartRequestRef.current === requestId) {
              setLiveStatus((current) => ({ ...current, [timeframe]: "offline" }));
            }
          };
          socket.onclose = () => {
            if (!controller.signal.aborted && chartRequestRef.current === requestId) {
              setLiveStatus((current) => ({ ...current, [timeframe]: "offline" }));
            }
          };
        })
        .catch((loadError) => {
          if (!controller.signal.aborted && chartRequestRef.current === requestId) {
            setLiveStatus((current) => ({ ...current, [timeframe]: "offline" }));
            setChartError((current) => ({
              ...current,
              [timeframe]: loadError?.message || "Nao foi possivel carregar este grafico.",
            }));
          }
        });
    });

    return () => {
      controller.abort();
      sockets.forEach((socket) => socket.close());
      pollTimers.forEach((pollTimer) => window.clearInterval(pollTimer));
    };
  }, [altChartTimeframe, chartMode, chartSymbol]);

  const favoriteSet = useMemo(() => new Set(favoriteSymbols), [favoriteSymbols]);
  const belowResults = useMemo(() => results.filter((item) => item.belowAnyAverage), [results]);
  const aboveResults = useMemo(() => results.filter((item) => item.aboveAnyAverage), [results]);

  const filteredBelowResults = useMemo(() => {
    const term = query.trim().toUpperCase();
    return belowResults.filter((item) => {
      const matchesQuery = !term || item.symbol.includes(term) || item.baseAsset.includes(term);
      const matchesFavorite = !showFavoritesOnly || favoriteSet.has(item.symbol);
      return matchesQuery && matchesFavorite;
    });
  }, [belowResults, favoriteSet, query, showFavoritesOnly]);

  const filteredAboveResults = useMemo(() => {
    const term = query.trim().toUpperCase();
    return aboveResults.filter((item) => {
      const matchesQuery = !term || item.symbol.includes(term) || item.baseAsset.includes(term);
      const matchesFavorite = !showFavoritesOnly || favoriteSet.has(item.symbol);
      return matchesQuery && matchesFavorite;
    });
  }, [aboveResults, favoriteSet, query, showFavoritesOnly]);

  const selected = useMemo(
    () => results.find((item) => item.symbol === selectedSymbol) || null,
    [results, selectedSymbol]
  );

  const summary = useMemo(() => {
    const strongTrend = results.filter((item) => item.adx >= 25).length;
    const strongerThanBtc = results.filter((item) => item.relativeToBtcPercent > 0).length;

    return {
      below: belowResults.length,
      above: aboveResults.length,
      strongTrend,
      strongerThanBtc,
    };
  }, [aboveResults.length, belowResults, results]);

  const progressPercent = progress.total ? Math.round((progress.checked / progress.total) * 100) : 0;
  const visibleFavoriteCount = results.filter((item) => favoriteSet.has(item.symbol)).length;
  const scannerControls = (
    <ScannerControls
      filters={filters}
      setFilters={setFilters}
      showFavoritesOnly={showFavoritesOnly}
      setShowFavoritesOnly={setShowFavoritesOnly}
      favoriteSymbols={favoriteSymbols}
      visibleFavoriteCount={visibleFavoriteCount}
      query={query}
      setQuery={setQuery}
      scanState={scanState}
      progress={progress}
      progressPercent={progressPercent}
      error={error}
    />
  );

  return (
    <main className={`app-shell theme-${theme}`}>
      <section className="mobile-scanner-screen">
        <header className="topbar">
          <div className="top-spacer" />
          <h1 className="brand-title">RicxZ</h1>

          <div className="top-actions">
            <StatusPill icon={<Wifi size={16} />} label={scanState === "loading" ? "Buscando" : "Online"} />
            <StatusPill icon={<Clock3 size={16} />} label={lastScan ? formatClock(lastScan) : "Aguardando"} />
            <button
              className="ghost-action"
              type="button"
              onClick={() => setTheme((current) => (current === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
              {theme === "light" ? "Escuro" : "Claro"}
            </button>
            <button className="primary-action" type="button" onClick={runScan} disabled={scanState === "loading"}>
              <RefreshCcw size={17} />
              Atualizar
            </button>
          </div>
        </header>

        <section className="stats-grid">
          <StatCard icon={<TrendingDown size={20} />} label="Abaixo MA/LSMA" value={summary.below} />
          <StatCard icon={<TrendingUp size={20} />} label="Acima MA/LSMA" value={summary.above} />
          <StatCard icon={<Activity size={20} />} label="ADX forte" value={summary.strongTrend} />
          <StatCard icon={<Clock3 size={20} />} label="Mais fortes que BTC" value={summary.strongerThanBtc} />
        </section>

        <div className="mobile-controls-slot">{scannerControls}</div>
      </section>

      <section className="workspace">
        <aside className="scanner-panel">
          <div className="desktop-controls-slot">{scannerControls}</div>

          <div className="coins-stage">
            <div className="table-card below-table">
              <div className="table-title">
                <Filter size={18} />
                <span>{filteredBelowResults.length} abaixo</span>
              </div>

              <div className="coin-list">
                {filteredBelowResults.map((item) => (
                  <CoinRow
                    zone="below"
                    key={item.symbol}
                    item={item}
                    selectedSymbol={selectedSymbol}
                    favorite={favoriteSet.has(item.symbol)}
                    onSelect={selectSymbol}
                    onToggleFavorite={toggleFavorite}
                  />
                ))}

                {scanState !== "loading" && filteredBelowResults.length === 0 ? (
                  <div className="empty-state">
                    {showFavoritesOnly
                      ? "Nenhuma favorita abaixo de MA/LSMA apareceu."
                      : "Nenhuma altcoin abaixo de MA/LSMA apareceu."}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="table-card above-table secondary-table">
              <div className="table-title">
                <TrendingUp size={18} />
                <span>{filteredAboveResults.length} acima</span>
                <div className="btc-chart-actions" aria-label="Timeframes dos graficos">
                  <button
                    className={chartMode === CHART_MODES.btc ? "btc-chart-button active" : "btc-chart-button"}
                    type="button"
                    onClick={() => {
                      setChartMode(CHART_MODES.btc);
                      setChartSymbol(BTC_CHART_SYMBOL);
                      if (isCompactLayout) {
                        setBtcQuadOpen(true);
                      } else {
                        setChartOverlayOpen(false);
                      }
                    }}
                  >
                    BTC Graf.
                  </button>
                </div>
              </div>

              <div className="coin-list secondary-list">
                {filteredAboveResults.map((item) => (
                  <CoinRow
                    zone="above"
                    key={item.symbol}
                    item={item}
                    selectedSymbol={selectedSymbol}
                    favorite={favoriteSet.has(item.symbol)}
                    onSelect={selectSymbol}
                    onToggleFavorite={toggleFavorite}
                  />
                ))}

                {scanState !== "loading" && filteredAboveResults.length === 0 ? (
                  <div className="empty-state">
                    {showFavoritesOnly
                      ? "Nenhuma favorita acima de MA/LSMA apareceu."
                      : "Nenhuma altcoin acima de MA/LSMA apareceu."}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </aside>

        <section className={chartOverlayOpen ? "detail-panel mobile-chart-open" : "detail-panel"}>
          <button className="mobile-chart-close" type="button" onClick={() => setChartOverlayOpen(false)}>
            <X size={18} />
            Fechar
          </button>

          <div className={chartMode === CHART_MODES.alt ? "selected-strip with-timeframe" : "selected-strip btc-dashboard"}>
            {chartMode === CHART_MODES.alt ? (
              <div className="chart-timeframe-actions" aria-label="Tempo do grafico da altcoin">
                {ALT_CHART_TIMEFRAME_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    className={altChartTimeframe === option.value ? "btc-chart-button active" : "btc-chart-button"}
                    type="button"
                    onClick={() => {
                      if (altChartTimeframe === option.value) return;
                      setAltChartTimeframe(option.value);
                      setChartCandles({});
                      setChartError({});
                      setLiveStatus({ [option.value]: "loading" });
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            ) : null}
            <SelectedMetric label="Preco" value={formatPrice(selected?.price)} />
            <SelectedMetric label="ADX 14" value={formatNumber(selected?.adx)} />
            <SelectedMetric label="vs BTC 24h" value={formatPercent(selected?.relativeToBtcPercent)} danger={selected?.relativeToBtcPercent < 0} />
          </div>

          {chartMode === CHART_MODES.btc && !isCompactLayout ? (
            <BtcQuadView embedded interval={btcInterval} onInterval={setBtcInterval} theme={theme} onFullscreen={() => setBtcQuadOpen(true)} />
          ) : null}

          {chartMode === CHART_MODES.alt && (!isCompactLayout || chartOverlayOpen) ? (
              <div className="alt-chart-grid">
                <CryptoChart
                  key={`${chartMode}-${chartSymbol || "empty-chart"}-${altChartTimeframe}`}
                  symbol={chartSymbol || BTC_CHART_SYMBOL}
                  candles={chartCandles[altChartTimeframe] || []}
                  liveStatus={liveStatus[altChartTimeframe] || "loading"}
                  error={chartError[altChartTimeframe] || ""}
                  theme={theme}
                  mode={chartMode}
                  timeframe={altChartTimeframe}
                  monthlyCandles={altMonthlyCandles}
                />
              </div>
            ) : null}
        </section>
      </section>

      {btcQuadOpen ? <BtcQuadView interval={btcInterval} onInterval={setBtcInterval} theme={theme} onClose={() => setBtcQuadOpen(false)} /> : null}
    </main>
  );
}

function ScannerControls({
  filters,
  setFilters,
  showFavoritesOnly,
  setShowFavoritesOnly,
  favoriteSymbols,
  visibleFavoriteCount,
  query,
  setQuery,
  scanState,
  progress,
  progressPercent,
  error,
}) {
  return (
    <>
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Scanner</p>
          <h2>Filtros</h2>
        </div>
        <SlidersHorizontal size={20} />
      </div>

      <div className="filter-grid">
        <label>
          <span>Universo</span>
          <select
            value={filters.universeSize}
            onChange={(event) => setFilters((current) => ({ ...current, universeSize: Number(event.target.value) }))}
          >
            <option value={30}>Top 30 CoinMarketCap</option>
            <option value={60}>Top 60 CoinMarketCap</option>
            <option value={100}>Top 100 CoinMarketCap</option>
            <option value={120}>Top 120 CoinMarketCap</option>
            <option value={150}>Top 150 CoinMarketCap</option>
          </select>
        </label>

        <button
          className={showFavoritesOnly ? "favorite-filter active" : "favorite-filter"}
          type="button"
          onClick={() => setShowFavoritesOnly((current) => !current)}
          title={`Mostrar apenas favoritas. Visiveis agora: ${visibleFavoriteCount}/${favoriteSymbols.length}`}
        >
          <Star size={16} />
          <span>Favoritos</span>
          <strong>{favoriteSymbols.length}</strong>
        </button>

        <label className="toggle-row">
          <input
            type="checkbox"
            checked={filters.autoRefresh}
            onChange={(event) => setFilters((current) => ({ ...current, autoRefresh: event.target.checked }))}
          />
          <span>Atualizar a cada 15 minutos</span>
        </label>
      </div>

      <div className="search-box">
        <Search size={18} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar BTC, ETH, SOL..." />
      </div>

      {progress.total ? (
        <div className="filter-note">
          Universo CMC: {formatUniverseCount(progress.total, filters.universeSize)} moedas analisadas
        </div>
      ) : null}

      {scanState === "loading" ? (
        <div className="progress-card">
          <div>
            <strong>{progressPercent}%</strong>
            <span>
              {progress.checked}/{progress.total || formatUniverseLimit(filters.universeSize)} moedas
            </span>
          </div>
          <div className="progress-track">
            <div style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      {error ? <div className="error-card">{error}</div> : null}
    </>
  );
}

function StatCard({ icon, label, value }) {
  return (
    <article className="stat-card">
      <div>{icon}</div>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}

function CoinRow({ item, selectedSymbol, favorite, onSelect, onToggleFavorite, zone }) {
  const isAbove = zone === "above" || (!zone && item.trendDirection === "bullish");
  const selectCurrent = () => onSelect(item.symbol);
  const selectByKeyboard = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectCurrent();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={["coin-row", isAbove ? "above" : "below", item.symbol === selectedSymbol ? "active" : ""]
        .filter(Boolean)
        .join(" ")}
      onClick={selectCurrent}
      onKeyDown={selectByKeyboard}
    >
      <div className="coin-main">
        <strong>{item.baseAsset}</strong>
        <span>{item.symbol}</span>
      </div>
      <div className="coin-price">
        <button
          className={favorite ? "favorite-star active" : "favorite-star"}
          type="button"
          aria-label={favorite ? `Remover ${item.symbol} dos favoritos` : `Favoritar ${item.symbol}`}
          title={favorite ? "Remover favorito" : "Favoritar"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleFavorite(item.symbol);
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Star size={15} fill={favorite ? "currentColor" : "none"} />
        </button>
        <strong>{formatPrice(item.price)}</strong>
        <span className={item.priceDistancePercent >= 0 ? "success" : "danger"}>{formatPercent(item.priceDistancePercent)}</span>
      </div>
      <div className="coin-tags">
        {item.pivotAlert ? <span className="tag-pivot-alert">{item.pivotAlert}</span> : null}
        <span>{item.trend}</span>
        <span className={item.relativeToBtcPercent >= 0 ? "tag-positive" : "tag-negative"}>{item.relativeLabel}</span>
        <span>ADX {formatNumber(item.adx)}</span>
      </div>
    </div>
  );
}

function StatusPill({ icon, label }) {
  return (
    <span className="status-pill">
      {icon}
      {label}
    </span>
  );
}

function SelectedMetric({ label, value, danger }) {
  return (
    <div className="selected-metric">
      <span>{label}</span>
      <strong className={danger ? "danger" : ""}>{value || "-"}</strong>
    </div>
  );
}

function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

function formatUniverseLimit(value) {
  return value > 0 ? value : 150;
}

function formatUniverseCount(total, limit) {
  return `${total}/${formatUniverseLimit(limit)}`;
}

async function fetchCandlesWithRetry(symbol, signal, limit, interval) {
  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fetchCandles(symbol, limit, signal, interval);
    } catch (error) {
      lastError = error;
      if (signal.aborted) throw error;
      await wait(450);
    }
  }

  throw lastError;
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function mergeFetchedCandles(current, incoming, limit) {
  const byOpenTime = new Map((current || []).map((candle) => [candle.openTime, candle]));
  incoming.forEach((candle) => byOpenTime.set(candle.openTime, candle));
  return [...byOpenTime.values()]
    .sort((a, b) => a.openTime - b.openTime)
    .slice(-limit);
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

function readStoredFavorites() {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    const parsed = JSON.parse(raw || "[]");
    return normalizeFavoriteSymbols(parsed);
  } catch {
    return [];
  }
}

function normalizeFavoriteSymbols(symbols) {
  if (!Array.isArray(symbols)) return [];
  return [...new Set(symbols.map(normalizeFavoriteSymbol).filter(Boolean))].sort();
}

function normalizeFavoriteSymbol(symbol) {
  if (typeof symbol !== "string") return "";
  const normalized = symbol.trim().toUpperCase();
  return normalized.endsWith("USDT") ? normalized : "";
}

function readStoredTheme() {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function writeLocalStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable on some mobile/private browser sessions.
  }
}
