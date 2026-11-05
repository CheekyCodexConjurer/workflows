window.__ModuleLoader__.load({
  id: "dsh-delegation-enforcement",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const {
      useState,
      useEffect,
      useRef,
      useMemo,
      useCallback,
      createElement: h,
    } = React;

    const DEFAULT_ROUTE = {
      provider: "openai-codex",
      model: "gpt-6-luna",
      reasoningEffort: "max",
    };

    const FALLBACK_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
    const LOCAL_STORAGE_BY_SESSION_KEY =
      "dsh.subagent.selectedWorkerRoutesBySession.v1";

    let clientPluginCtx = null;

    function readLocalSessionMap() {
      try {
        const raw = window.localStorage?.getItem(LOCAL_STORAGE_BY_SESSION_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed
          : {};
      } catch {
        return {};
      }
    }

    const EMPTY_ROUTE_PAIR = { depth1: null, depth2: null };

    function normalizeStoredRoute(candidate) {
      if (candidate === null) return null;
      if (
        candidate &&
        typeof candidate.provider === "string" &&
        candidate.provider.trim() &&
        typeof candidate.model === "string" &&
        candidate.model.trim()
      ) {
        return {
          provider: candidate.provider.trim(),
          model: candidate.model.trim(),
          reasoningEffort:
            typeof candidate.reasoningEffort === "string" &&
            candidate.reasoningEffort.trim()
              ? candidate.reasoningEffort.trim()
              : "max",
        };
      }
      return undefined;
    }

    // A legacy single-route entry applies to both tabs. A stored pair keeps
    // each tab independent; null on a tab means the default route.
    function readLocalFallbackState(sessionId) {
      const cleanId =
        typeof sessionId === "string" && sessionId.trim()
          ? sessionId.trim()
          : null;
      if (!cleanId) return { hasExplicitChoice: false, routes: EMPTY_ROUTE_PAIR };
      try {
        const map = readLocalSessionMap();
        if (!(cleanId in map)) {
          return { hasExplicitChoice: false, routes: EMPTY_ROUTE_PAIR };
        }
        const entry = map[cleanId];
        const stored =
          entry && typeof entry === "object" && "routes" in entry
            ? entry.routes
            : entry && typeof entry === "object" && "route" in entry
            ? entry.route
            : entry;
        if (stored && typeof stored === "object" && "depth1" in stored) {
          const depth1 = normalizeStoredRoute(stored.depth1);
          const depth2 = normalizeStoredRoute(stored.depth2);
          if (depth1 !== undefined && depth2 !== undefined) {
            return {
              hasExplicitChoice: true,
              routes: { depth1, depth2 },
            };
          }
        }
        const single = normalizeStoredRoute(stored);
        if (single !== undefined) {
          return {
            hasExplicitChoice: true,
            routes: { depth1: single, depth2: single },
          };
        }
      } catch {
        // Ignore storage read errors
      }
      return { hasExplicitChoice: false, routes: EMPTY_ROUTE_PAIR };
    }

    function readLocalFallbackRoutes(sessionId) {
      return readLocalFallbackState(sessionId).routes;
    }

    function writeLocalFallbackRoutes(sessionId, routes) {
      const cleanId =
        typeof sessionId === "string" && sessionId.trim()
          ? sessionId.trim()
          : null;
      if (!cleanId) return;
      try {
        const map = readLocalSessionMap();
        map[cleanId] = {
          routes: {
            depth1: routes?.depth1 ?? null,
            depth2: routes?.depth2 ?? null,
          },
          updatedAt: Date.now(),
        };
        window.localStorage?.setItem(
          LOCAL_STORAGE_BY_SESSION_KEY,
          JSON.stringify(map)
        );
      } catch {
        // Ignore storage write errors
      }
    }

    function normalizeGroupsFromHostCatalog(rawGroups) {
      if (!Array.isArray(rawGroups)) return [];
      const normalized = [];
      for (const group of rawGroups) {
        if (!group || typeof group.id !== "string" || !group.id.trim()) continue;
        const models = [];
        for (const model of Array.isArray(group.models) ? group.models : []) {
          if (!model || typeof model.id !== "string" || !model.id.trim()) {
            continue;
          }
          const rawEfforts = Array.isArray(model.efforts)
            ? model.efforts
            : Array.isArray(model.reasoning?.efforts)
            ? model.reasoning.efforts
            : [];
          const efforts = rawEfforts
            .map((entry) =>
              typeof entry === "string"
                ? entry.trim()
                : typeof entry?.id === "string"
                ? entry.id.trim()
                : ""
            )
            .filter(Boolean);
          const defaultEffort =
            (typeof model.defaultEffort === "string" &&
              model.defaultEffort.trim()) ||
            (typeof model.reasoning?.defaultEffort === "string" &&
              model.reasoning.defaultEffort.trim()) ||
            (typeof model.reasoning?.default === "string" &&
              model.reasoning.default.trim()) ||
            (efforts.length > 0 ? efforts.at(-1) : null);
          models.push({
            id: model.id.trim(),
            name:
              typeof model.name === "string" && model.name.trim()
                ? model.name.trim()
                : model.id.trim(),
            efforts,
            defaultEffort,
          });
        }
        if (models.length > 0) {
          normalized.push({
            id: group.id.trim(),
            name:
              typeof group.name === "string" && group.name.trim()
                ? group.name.trim()
                : group.id.trim(),
            models,
          });
        }
      }
      return normalized;
    }

    function ensureDefaultModelInGroups(groups, defaultRoute = DEFAULT_ROUTE) {
      const copy = groups.map((g) => ({
        ...g,
        models: Array.isArray(g.models) ? [...g.models] : [],
      }));
      let defGroup = copy.find((g) => g.id === defaultRoute.provider);
      if (!defGroup) {
        defGroup = {
          id: defaultRoute.provider,
          name: "OpenAI Codex",
          models: [],
        };
        copy.unshift(defGroup);
      }
      if (!defGroup.models.some((m) => m.id === defaultRoute.model)) {
        defGroup.models.unshift({
          id: defaultRoute.model,
          name:
            defaultRoute.model === "gpt-6-luna"
              ? "GPT-6 Luna"
              : defaultRoute.model,
          efforts: FALLBACK_EFFORTS,
          defaultEffort: defaultRoute.reasoningEffort || "max",
        });
      }
      return copy;
    }

    async function fetchCatalogViaDshRemote() {
      try {
        const ctx = clientPluginCtx;
        if (!ctx || typeof ctx.get !== "function") return [];
        let sessionApi = null;
        try {
          sessionApi =
            ctx.get("remote.session") ?? ctx.get("remote.session", false);
        } catch {
          sessionApi = null;
        }
        if (!sessionApi) {
          try {
            const remote = ctx.get("remote") ?? ctx.get("remote", false);
            sessionApi = remote?.session ?? null;
          } catch {
            sessionApi = null;
          }
        }
        if (typeof sessionApi?.modelCatalog === "function") {
          const response = await sessionApi.modelCatalog();
          const rawGroups = response?.ok
            ? response.value?.groups
            : response?.groups;
          const groups = normalizeGroupsFromHostCatalog(rawGroups);
          if (groups.length > 0) return groups;
        }
        const modelDirs =
          ctx.get("modelDirectories") ?? ctx.get("modelDirectories", false);
        const snap = modelDirs?.catalog?.store?.getSnapshot?.();
        if (snap?.value?.groups) {
          return normalizeGroupsFromHostCatalog(snap.value.groups);
        }
        return [];
      } catch {
        return [];
      }
    }

    function routesEqual(left, right) {
      if (!left || !right) return left === right;
      return (
        left.provider === right.provider &&
        left.model === right.model &&
        (left.reasoningEffort || "max") === (right.reasoningEffort || "max")
      );
    }

    function normalizeServerRoute(candidate) {
      return normalizeStoredRoute(candidate) ?? null;
    }

    // A response without the pair is the pre-restart engine: one route stands
    // for both tabs, unless this session already holds a local pair. null on
    // either side means the default route.
    function routesFromServerPayload(data, resolvedDefault, localRoutes) {
      if (!data || typeof data !== "object") return null;
      const fallback = resolvedDefault ?? DEFAULT_ROUTE;
      if (
        data.routes &&
        typeof data.routes === "object" &&
        "depth1" in data.routes &&
        "depth2" in data.routes
      ) {
        const current = {
          depth1: normalizeServerRoute(data.routes.depth1),
          depth2: normalizeServerRoute(data.routes.depth2),
        };
        return {
          paired: true,
          current,
          // data.effective is the legacy single route and follows depth 1 when
          // the two differ. A null side means the default, never the other depth.
          effective: effectivePairFromCurrent(current, fallback),
        };
      }
      if ("current" in data || "effective" in data) {
        const single = normalizeServerRoute(data.current);
        const hasLocalPair = Boolean(
          localRoutes &&
            typeof localRoutes === "object" &&
            ("depth1" in localRoutes || "depth2" in localRoutes)
        );
        const current = hasLocalPair
          ? {
              depth1: localRoutes.depth1 ?? null,
              depth2: localRoutes.depth2 ?? null,
            }
          : { depth1: single, depth2: single };
        return {
          paired: false,
          current,
          effective: data.effective ?? fallback,
        };
      }
      return null;
    }

    function effectivePairFromCurrent(current, fallback) {
      const base = fallback ?? DEFAULT_ROUTE;
      return {
        depth1: current?.depth1 ?? base,
        depth2: current?.depth2 ?? base,
      };
    }

    function modelShortNameForRoute(route, groups) {
      if (!route) return formatModelShortName(DEFAULT_ROUTE.model, null);
      for (const group of groups) {
        if (group.id !== route.provider) continue;
        const found = (group.models || []).find((m) => m.id === route.model);
        if (found) return formatModelShortName(route.model, found.name);
      }
      return formatModelShortName(
        route.model,
        route.model === "gpt-6-luna" ? "GPT-6 Luna" : null
      );
    }

    function closedButtonLabel(currentRoutes, effectiveRoutes, defaultRoute, groups) {
      const fallback = defaultRoute ?? DEFAULT_ROUTE;
      const depth1 =
        currentRoutes?.depth1 ?? effectiveRoutes?.depth1 ?? fallback;
      const depth2 =
        currentRoutes?.depth2 ?? effectiveRoutes?.depth2 ?? fallback;
      if (!routesEqual(depth1, depth2)) {
        return {
          label: "Hybrid",
          title: `Modelo dos subagentes: Hybrid (Depth 1 ${depth1.provider}/${depth1.model}, Depth 2 ${depth2.provider}/${depth2.model})`,
        };
      }
      const effort = depth1.reasoningEffort || "max";
      return {
        label: `${modelShortNameForRoute(depth1, groups)} (${effort})`,
        title: `Modelo dos subagentes (depth=1..2): ${depth1.provider}/${depth1.model} (${effort})`,
      };
    }

    function formatModelShortName(modelId, modelName) {
      if (typeof modelName === "string" && modelName.trim()) {
        return modelName.trim();
      }
      if (typeof modelId === "string" && modelId.trim()) {
        return modelId.trim();
      }
      return DEFAULT_ROUTE.model;
    }

    function SubagentModelSelector(props) {
      const activeSessionId =
        typeof props?.sessionId === "string" && props.sessionId.trim()
          ? props.sessionId.trim()
          : null;
      const [open, setOpen] = useState(false);
      const [loading, setLoading] = useState(false);
      const [search, setSearch] = useState("");
      const [groups, setGroups] = useState(() =>
        ensureDefaultModelInGroups([], DEFAULT_ROUTE)
      );
      const [activeDepth, setActiveDepth] = useState(1);
      const [currentRoutes, setCurrentRoutes] = useState(() =>
        readLocalFallbackRoutes(activeSessionId)
      );
      const [effectiveRoutes, setEffectiveRoutes] = useState(() => {
        const local = readLocalFallbackRoutes(activeSessionId);
        return {
          depth1: local.depth1 ?? DEFAULT_ROUTE,
          depth2: local.depth2 ?? DEFAULT_ROUTE,
        };
      });
      const [defaultRoute, setDefaultRoute] = useState(DEFAULT_ROUTE);
      const containerRef = useRef(null);
      const searchInputRef = useRef(null);
      const mutationSeqRef = useRef(0);
      const currentRoutesRef = useRef(currentRoutes);

      useEffect(() => {
        currentRoutesRef.current = currentRoutes;
      }, [currentRoutes]);

      const loadStateAndCatalog = useCallback(
        async (withCatalog = false, targetSessionId = activeSessionId) => {
          const loadSeq = mutationSeqRef.current;
          const querySuffix = targetSessionId
            ? `?sessionId=${encodeURIComponent(targetSessionId)}`
            : "";
          try {
            if (withCatalog) setLoading(true);
            let httpGroups = [];
            let httpOk = false;
            let resolvedDefault = DEFAULT_ROUTE;
            try {
              const endpoint =
                (withCatalog
                  ? "/dsh-subagent-model/catalog"
                  : "/dsh-subagent-model/state") + querySuffix;
              const res = await fetch(endpoint, {
                method: "GET",
                headers: { Accept: "application/json" },
                cache: "no-store",
              });
              if (res.ok) {
                const data = await res.json();
                if (data && typeof data === "object") {
                  httpOk = true;
                  if (
                    data.defaultRoute &&
                    typeof data.defaultRoute === "object"
                  ) {
                    resolvedDefault = data.defaultRoute;
                    setDefaultRoute(data.defaultRoute);
                  }
                  if (Array.isArray(data.groups)) {
                    httpGroups = normalizeGroupsFromHostCatalog(data.groups);
                  }
                  if (mutationSeqRef.current === loadSeq) {
                    const freshLocalState =
                      readLocalFallbackState(targetSessionId);
                    const serverPair = routesFromServerPayload(
                      data,
                      resolvedDefault,
                      freshLocalState.hasExplicitChoice
                        ? freshLocalState.routes
                        : null
                    );
                    if (serverPair) {
                      setCurrentRoutes(serverPair.current);
                      if (serverPair.paired) {
                        writeLocalFallbackRoutes(
                          targetSessionId,
                          serverPair.current
                        );
                      }
                      setEffectiveRoutes(
                        serverPair.paired
                          ? serverPair.effective
                          : effectivePairFromCurrent(
                              serverPair.current,
                              serverPair.effective
                            )
                      );
                    } else if (freshLocalState.hasExplicitChoice) {
                      // Sync a local pair made before the Host route was mounted.
                      // A legacy single route was already expanded to both tabs.
                      setCurrentRoutes(freshLocalState.routes);
                      setEffectiveRoutes(
                        effectivePairFromCurrent(
                          freshLocalState.routes,
                          resolvedDefault
                        )
                      );
                      for (const depth of [1, 2]) {
                        const key = depth === 1 ? "depth1" : "depth2";
                        const route = freshLocalState.routes[key];
                        if (!route) continue;
                        fetch("/dsh-subagent-model/select", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            ...(targetSessionId
                              ? { sessionId: targetSessionId }
                              : {}),
                            depth,
                            ...route,
                          }),
                        }).catch(() => {});
                      }
                    } else {
                      setCurrentRoutes(EMPTY_ROUTE_PAIR);
                      setEffectiveRoutes(
                        effectivePairFromCurrent(
                          EMPTY_ROUTE_PAIR,
                          data.effective ?? resolvedDefault
                        )
                      );
                    }
                  }
                }
              }
            } catch {
              // Fall through to native DSH remote catalog when HTTP route is not yet mounted
            }

            if (!httpOk && mutationSeqRef.current === loadSeq) {
              const freshLocalState = readLocalFallbackState(targetSessionId);
              if (freshLocalState.hasExplicitChoice) {
                setCurrentRoutes(freshLocalState.routes);
                setEffectiveRoutes(
                  effectivePairFromCurrent(
                    freshLocalState.routes,
                    resolvedDefault
                  )
                );
              } else {
                setCurrentRoutes(EMPTY_ROUTE_PAIR);
                setEffectiveRoutes(
                  effectivePairFromCurrent(EMPTY_ROUTE_PAIR, resolvedDefault)
                );
              }
            }

            if (withCatalog) {
              const remoteGroups =
                httpGroups.length <= 1 ? await fetchCatalogViaDshRemote() : [];
              const mergedGroups =
                remoteGroups.length > 0 ? remoteGroups : httpGroups;
              setGroups(
                ensureDefaultModelInGroups(mergedGroups, resolvedDefault)
              );
            }
          } finally {
            if (withCatalog) setLoading(false);
          }
        },
        [activeSessionId]
      );

      useEffect(() => {
        mutationSeqRef.current += 1;
        const localRoutes = readLocalFallbackRoutes(activeSessionId);
        setCurrentRoutes(localRoutes);
        setEffectiveRoutes(
          effectivePairFromCurrent(localRoutes, defaultRoute ?? DEFAULT_ROUTE)
        );
        setActiveDepth(1);
        loadStateAndCatalog(true, activeSessionId);
      }, [activeSessionId, loadStateAndCatalog]);

      useEffect(() => {
        if (!open) return undefined;
        loadStateAndCatalog(true, activeSessionId);
        const timer = setTimeout(() => {
          searchInputRef.current?.focus?.();
        }, 20);
        const onPointerDown = (event) => {
          if (
            containerRef.current &&
            !containerRef.current.contains(event.target)
          ) {
            setOpen(false);
          }
        };
        const onKeyDown = (event) => {
          if (event.key === "Escape") {
            setOpen(false);
          }
        };
        document.addEventListener("mousedown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown, true);
        return () => {
          clearTimeout(timer);
          document.removeEventListener("mousedown", onPointerDown, true);
          document.removeEventListener("keydown", onKeyDown, true);
        };
      }, [open, loadStateAndCatalog]);

      const depthKey = activeDepth === 2 ? "depth2" : "depth1";
      const activeCurrent = currentRoutes[depthKey] ?? null;
      const activeRoute =
        activeCurrent ??
        effectiveRoutes[depthKey] ??
        defaultRoute ??
        DEFAULT_ROUTE;
      const isCustom = Boolean(
        activeCurrent && !routesEqual(activeCurrent, defaultRoute)
      );
      const closedLabel = useMemo(
        () =>
          closedButtonLabel(
            currentRoutes,
            effectiveRoutes,
            defaultRoute,
            groups
          ),
        [currentRoutes, effectiveRoutes, defaultRoute, groups]
      );

      const activeModelMeta = useMemo(() => {
        for (const group of groups) {
          if (group.id !== activeRoute.provider) continue;
          const found = (group.models || []).find(
            (m) => m.id === activeRoute.model
          );
          if (found) {
            return {
              groupName: group.name || group.id,
              modelName: found.name || found.id,
              efforts:
                Array.isArray(found.efforts) && found.efforts.length > 0
                  ? found.efforts
                  : FALLBACK_EFFORTS,
              defaultEffort: found.defaultEffort || "max",
            };
          }
        }
        return {
          groupName: activeRoute.provider,
          modelName:
            activeRoute.model === "gpt-6-luna"
              ? "GPT-6 Luna"
              : activeRoute.model,
          efforts: FALLBACK_EFFORTS,
          defaultEffort: activeRoute.reasoningEffort || "max",
        };
      }, [groups, activeRoute]);

      const applySelection = useCallback(
        async (payload) => {
          const depth = payload?.depth === 2 ? 2 : 1;
          const key = depth === 2 ? "depth2" : "depth1";
          mutationSeqRef.current += 1;
          const selectSeq = mutationSeqRef.current;
          const optimisticRoute = payload?.reset
            ? null
            : {
                provider: payload.provider,
                model: payload.model,
                reasoningEffort: payload.reasoningEffort || "max",
              };
          // Apply only the active tab so the other depth stays untouched.
          const nextRoutes = {
            ...currentRoutesRef.current,
            [key]: optimisticRoute,
          };
          currentRoutesRef.current = nextRoutes;
          setCurrentRoutes(nextRoutes);
          writeLocalFallbackRoutes(activeSessionId, nextRoutes);
          setEffectiveRoutes((prev) => ({
            ...prev,
            [key]: optimisticRoute ?? defaultRoute ?? DEFAULT_ROUTE,
          }));

          try {
            const res = await fetch("/dsh-subagent-model/select", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                depth,
                ...(payload?.reset
                  ? { reset: true }
                  : {
                      provider: optimisticRoute.provider,
                      model: optimisticRoute.model,
                      reasoningEffort: optimisticRoute.reasoningEffort,
                    }),
              }),
            });
            if (res.ok) {
              const data = await res.json();
              if (data && data.ok && mutationSeqRef.current === selectSeq) {
                const resolvedDefault = data.defaultRoute ?? defaultRoute;
                const serverPair = routesFromServerPayload(
                  data,
                  resolvedDefault,
                  currentRoutesRef.current
                );
                if (serverPair) {
                  const confirmed = serverPair.paired
                    ? serverPair.current
                    : {
                        ...currentRoutesRef.current,
                        [key]: optimisticRoute,
                      };
                  currentRoutesRef.current = confirmed;
                  setCurrentRoutes(confirmed);
                  writeLocalFallbackRoutes(activeSessionId, confirmed);
                  setEffectiveRoutes(
                    serverPair.paired
                      ? serverPair.effective
                      : effectivePairFromCurrent(confirmed, resolvedDefault)
                  );
                }
                if (data.defaultRoute) setDefaultRoute(data.defaultRoute);
              }
            }
          } catch {
            // Keep optimistic selection in localStorage when offline or before Host restart
          }
        },
        [activeSessionId, defaultRoute]
      );

      const handleSelectModel = useCallback(
        (providerId, modelObj) => {
          const supportedEfforts =
            Array.isArray(modelObj.efforts) && modelObj.efforts.length > 0
              ? modelObj.efforts
              : FALLBACK_EFFORTS;
          const currentEffort = activeRoute.reasoningEffort || "max";
          const nextEffort = supportedEfforts.includes(currentEffort)
            ? currentEffort
            : modelObj.defaultEffort || supportedEfforts.at(-1) || "max";
          applySelection({
            depth: activeDepth,
            provider: providerId,
            model: modelObj.id,
            reasoningEffort: nextEffort,
          });
        },
        [activeDepth, activeRoute, applySelection]
      );

      const handleSelectEffort = useCallback(
        (effort) => {
          applySelection({
            depth: activeDepth,
            provider: activeRoute.provider,
            model: activeRoute.model,
            reasoningEffort: effort,
          });
        },
        [activeDepth, activeRoute, applySelection]
      );

      const handleReset = useCallback(() => {
        applySelection({ depth: activeDepth, reset: true });
      }, [activeDepth, applySelection]);

      const filteredGroups = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return groups;
        return groups
          .map((group) => {
            const groupMatches =
              String(group.name || "").toLowerCase().includes(q) ||
              String(group.id || "").toLowerCase().includes(q);
            const models = (group.models || []).filter(
              (m) =>
                groupMatches ||
                String(m.name || "").toLowerCase().includes(q) ||
                String(m.id || "").toLowerCase().includes(q)
            );
            return models.length > 0 ? { ...group, models } : null;
          })
          .filter(Boolean);
      }, [groups, search]);

      const buttonLabel = closedLabel.label;

      return h(
        "div",
        {
          ref: containerRef,
          "data-composer-overlay": "true",
          onMouseDown: (e) => e.stopPropagation(),
          onClick: (e) => e.stopPropagation(),
          style: {
            position: "relative",
            display: "inline-flex",
            alignItems: "center",
            marginRight: "4px",
          },
        },
        h(
          "button",
          {
            type: "button",
            onClick: (e) => {
              e.stopPropagation();
              setOpen((prev) => !prev);
            },
            title: closedLabel.title,
            "aria-label": "Selecionar modelo e reasoning effort dos subagentes",
            "data-testid": "subagent-model-selector-button",
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              height: "28px",
              padding: "0 9px",
              borderRadius: "6px",
              border: isCustom
                ? "1px solid rgba(56, 189, 248, 0.45)"
                : "1px solid rgba(255, 255, 255, 0.12)",
              background: isCustom
                ? "rgba(14, 116, 144, 0.22)"
                : "rgba(255, 255, 255, 0.05)",
              color: "rgba(255, 255, 255, 0.88)",
              fontSize: "12px",
              fontWeight: 500,
              lineHeight: 1,
              cursor: "pointer",
              whiteSpace: "nowrap",
              transition: "background 0.15s ease, border-color 0.15s ease",
            },
          },
          h(
            "span",
            {
              style: {
                display: "inline-flex",
                alignItems: "center",
                padding: "2px 4px",
                borderRadius: "4px",
                background: isCustom
                  ? "rgba(56, 189, 248, 0.25)"
                  : "rgba(255, 255, 255, 0.1)",
                color: isCustom ? "#7dd3fc" : "rgba(255, 255, 255, 0.7)",
                fontSize: "10px",
                fontWeight: 600,
                letterSpacing: "0.02em",
                textTransform: "uppercase",
              },
            },
            "Sub"
          ),
          h(
            "span",
            {
              style: {
                maxWidth: "155px",
                overflow: "hidden",
                textOverflow: "ellipsis",
              },
            },
            buttonLabel
          ),
          h(
            "span",
            {
              style: {
                opacity: 0.6,
                fontSize: "9px",
              },
            },
            open ? "▲" : "▼"
          )
        ),
        open
          ? h(
              "div",
              {
                "data-testid": "subagent-model-selector-popover",
                "data-composer-overlay": "true",
                onMouseDown: (e) => e.stopPropagation(),
                onClick: (e) => e.stopPropagation(),
                style: {
                  position: "absolute",
                  bottom: "calc(100% + 8px)",
                  right: 0,
                  width: "320px",
                  maxHeight: "420px",
                  display: "flex",
                  flexDirection: "column",
                  borderRadius: "10px",
                  border: "1px solid rgba(255, 255, 255, 0.14)",
                  background: "#18181b",
                  boxShadow: "0 12px 32px rgba(0, 0, 0, 0.55)",
                  color: "#f4f4f5",
                  zIndex: 9999,
                  overflow: "hidden",
                },
              },
              h(
                "div",
                {
                  style: {
                    padding: "10px 12px 8px",
                    borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  },
                },
                h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    },
                  },
                  h(
                    "div",
                    {
                      role: "tablist",
                      "aria-label": "Depth",
                      style: {
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "2px",
                        padding: "2px",
                        borderRadius: "6px",
                        background: "rgba(255, 255, 255, 0.06)",
                      },
                    },
                    [1, 2].map((depth) => {
                      const selected = activeDepth === depth;
                      return h(
                        "button",
                        {
                          key: depth,
                          type: "button",
                          role: "tab",
                          "aria-selected": selected,
                          "data-testid": `subagent-model-depth-tab-${depth}`,
                          onClick: (e) => {
                            e.stopPropagation();
                            setActiveDepth(depth);
                          },
                          style: {
                            padding: "3px 7px",
                            borderRadius: "4px",
                            border: "none",
                            background: selected
                              ? "rgba(56, 189, 248, 0.22)"
                              : "transparent",
                            color: selected
                              ? "#e0f2fe"
                              : "rgba(255, 255, 255, 0.62)",
                            fontSize: "11px",
                            fontWeight: selected ? 600 : 500,
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                          },
                        },
                        depth === 1 ? "Depth 1" : "Depth 2"
                      );
                    })
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onClick: (e) => {
                        e.stopPropagation();
                        handleReset();
                      },
                      disabled: !isCustom,
                      style: {
                        padding: "3px 7px",
                        borderRadius: "5px",
                        border: "1px solid rgba(255, 255, 255, 0.14)",
                        background: isCustom
                          ? "rgba(255, 255, 255, 0.09)"
                          : "transparent",
                        color: isCustom
                          ? "#7dd3fc"
                          : "rgba(255, 255, 255, 0.4)",
                        fontSize: "11px",
                        cursor: isCustom ? "pointer" : "default",
                      },
                    },
                    "Padrão: GPT-6 Luna (max)"
                  )
                ),
                h("input", {
                  ref: searchInputRef,
                  type: "text",
                  value: search,
                  onChange: (e) => setSearch(e.target.value),
                  placeholder: "Buscar provedor ou modelo...",
                  style: {
                    width: "100%",
                    boxSizing: "border-box",
                    padding: "6px 8px",
                    borderRadius: "6px",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    background: "rgba(0, 0, 0, 0.3)",
                    color: "#fff",
                    fontSize: "12px",
                    outline: "none",
                  },
                }),
                h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "4px",
                      paddingTop: "2px",
                    },
                  },
                  h(
                    "span",
                    {
                      style: {
                        fontSize: "11px",
                        color: "rgba(255, 255, 255, 0.6)",
                      },
                    },
                    "Esforço:"
                  ),
                  h(
                    "div",
                    {
                      style: {
                        display: "inline-flex",
                        gap: "4px",
                        flexWrap: "wrap",
                      },
                    },
                    activeModelMeta.efforts.map((effort) => {
                      const selectedEffort =
                        (activeRoute.reasoningEffort || "max") === effort;
                      return h(
                        "button",
                        {
                          key: effort,
                          type: "button",
                          onClick: (e) => {
                            e.stopPropagation();
                            handleSelectEffort(effort);
                          },
                          style: {
                            padding: "2px 6px",
                            borderRadius: "4px",
                            border: selectedEffort
                              ? "1px solid rgba(56, 189, 248, 0.6)"
                              : "1px solid rgba(255, 255, 255, 0.12)",
                            background: selectedEffort
                              ? "rgba(14, 116, 144, 0.35)"
                              : "rgba(255, 255, 255, 0.04)",
                            color: selectedEffort
                              ? "#e0f2fe"
                              : "rgba(255, 255, 255, 0.75)",
                            fontSize: "11px",
                            fontWeight: selectedEffort ? 600 : 400,
                            cursor: "pointer",
                          },
                        },
                        effort
                      );
                    })
                  )
                )
              ),
              h(
                "div",
                {
                  style: {
                    overflowY: "auto",
                    maxHeight: "280px",
                    padding: "6px",
                  },
                },
                loading && groups.length === 0
                  ? h(
                      "div",
                      {
                        style: {
                          padding: "14px",
                          textAlign: "center",
                          fontSize: "12px",
                          color: "rgba(255, 255, 255, 0.5)",
                        },
                      },
                      "Carregando modelos..."
                    )
                  : filteredGroups.length === 0
                  ? h(
                      "div",
                      {
                        style: {
                          padding: "14px",
                          textAlign: "center",
                          fontSize: "12px",
                          color: "rgba(255, 255, 255, 0.5)",
                        },
                      },
                      "Nenhum modelo encontrado."
                    )
                  : filteredGroups.map((group) =>
                      h(
                        "div",
                        {
                          key: group.id,
                          style: { marginBottom: "8px" },
                        },
                        h(
                          "div",
                          {
                            style: {
                              padding: "4px 6px",
                              fontSize: "10px",
                              fontWeight: 600,
                              textTransform: "uppercase",
                              letterSpacing: "0.04em",
                              color: "rgba(255, 255, 255, 0.45)",
                            },
                          },
                          group.name || group.id
                        ),
                        (group.models || []).map((model) => {
                          const isSelected =
                            activeRoute.provider === group.id &&
                            activeRoute.model === model.id;
                          return h(
                            "button",
                            {
                              key: `${group.id}/${model.id}`,
                              type: "button",
                              onClick: (e) => {
                                e.stopPropagation();
                                handleSelectModel(group.id, model);
                              },
                              style: {
                                width: "100%",
                                textAlign: "left",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "8px",
                                padding: "6px 8px",
                                borderRadius: "6px",
                                border: "none",
                                background: isSelected
                                  ? "rgba(56, 189, 248, 0.16)"
                                  : "transparent",
                                color: isSelected
                                  ? "#e0f2fe"
                                  : "rgba(255, 255, 255, 0.85)",
                                fontSize: "12px",
                                cursor: "pointer",
                              },
                            },
                            h(
                              "span",
                              {
                                style: {
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  fontWeight: isSelected ? 600 : 400,
                                },
                              },
                              model.name || model.id
                            ),
                            h(
                              "span",
                              {
                                style: {
                                  fontSize: "10px",
                                  color: isSelected
                                    ? "#7dd3fc"
                                    : "rgba(255, 255, 255, 0.4)",
                                  flexShrink: 0,
                                },
                              },
                              isSelected
                                ? activeRoute.reasoningEffort || "max"
                                : model.defaultEffort || ""
                            )
                          );
                        })
                      )
                    )
              )
            )
          : null
      );
    }

    exports.inject = ["slots"];
    exports.apply = (ctx) => {
      clientPluginCtx = ctx;
      const slots =
        typeof ctx?.get === "function" ? ctx.get("slots") : ctx?.slots;
      if (!slots) return;
      slots.inject("conversation.input.right", () =>
        slots.register(
          {
            name: "conversation.input.right",
            key: "subagent-model-selector",
            id: "subagent-model-selector",
            order: 50,
            inject: (sessionId) => ({ sessionId }),
          },
          SubagentModelSelector
        )
      );
    };

    return module.exports;
  },
});
