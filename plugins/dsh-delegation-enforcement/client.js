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

    function readLocalFallbackState(sessionId) {
      const cleanId =
        typeof sessionId === "string" && sessionId.trim()
          ? sessionId.trim()
          : null;
      if (!cleanId) return { hasExplicitChoice: false, route: null };
      try {
        const map = readLocalSessionMap();
        if (!(cleanId in map)) {
          return { hasExplicitChoice: false, route: null };
        }
        const entry = map[cleanId];
        const candidate =
          entry && typeof entry === "object" && "route" in entry
            ? entry.route
            : entry;
        if (candidate === null) {
          return { hasExplicitChoice: true, route: null };
        }
        if (
          candidate &&
          typeof candidate.provider === "string" &&
          candidate.provider.trim() &&
          typeof candidate.model === "string" &&
          candidate.model.trim()
        ) {
          return {
            hasExplicitChoice: true,
            route: {
              provider: candidate.provider.trim(),
              model: candidate.model.trim(),
              reasoningEffort:
                typeof candidate.reasoningEffort === "string" &&
                candidate.reasoningEffort.trim()
                  ? candidate.reasoningEffort.trim()
                  : "max",
            },
          };
        }
      } catch {
        // Ignore storage read errors
      }
      return { hasExplicitChoice: false, route: null };
    }

    function readLocalFallbackRoute(sessionId) {
      return readLocalFallbackState(sessionId).route;
    }

    function writeLocalFallbackRoute(sessionId, routeOrNull) {
      const cleanId =
        typeof sessionId === "string" && sessionId.trim()
          ? sessionId.trim()
          : null;
      if (!cleanId) return;
      try {
        const map = readLocalSessionMap();
        map[cleanId] = {
          route: routeOrNull ?? null,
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
      const [currentRoute, setCurrentRoute] = useState(() =>
        readLocalFallbackRoute(activeSessionId)
      );
      const [effectiveRoute, setEffectiveRoute] = useState(
        () => readLocalFallbackRoute(activeSessionId) ?? DEFAULT_ROUTE
      );
      const [defaultRoute, setDefaultRoute] = useState(DEFAULT_ROUTE);
      const containerRef = useRef(null);
      const searchInputRef = useRef(null);
      const mutationSeqRef = useRef(0);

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
                    if (data.current) {
                      setCurrentRoute(data.current);
                      writeLocalFallbackRoute(targetSessionId, data.current);
                      setEffectiveRoute(
                        data.effective ?? data.current ?? resolvedDefault
                      );
                    } else if (
                      freshLocalState.hasExplicitChoice &&
                      freshLocalState.route
                    ) {
                      // Sync local selection made for this session before Host route was mounted
                      setCurrentRoute(freshLocalState.route);
                      setEffectiveRoute(freshLocalState.route);
                      fetch("/dsh-subagent-model/select", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          ...(targetSessionId
                            ? { sessionId: targetSessionId }
                            : {}),
                          ...freshLocalState.route,
                        }),
                      }).catch(() => {});
                    } else {
                      setCurrentRoute(null);
                      setEffectiveRoute(data.effective ?? resolvedDefault);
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
                setCurrentRoute(freshLocalState.route);
                setEffectiveRoute(freshLocalState.route ?? resolvedDefault);
              } else {
                setCurrentRoute(null);
                setEffectiveRoute(resolvedDefault);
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
        const localRoute = readLocalFallbackRoute(activeSessionId);
        setCurrentRoute(localRoute);
        setEffectiveRoute(localRoute ?? defaultRoute ?? DEFAULT_ROUTE);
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

      const activeRoute =
        currentRoute ?? effectiveRoute ?? defaultRoute ?? DEFAULT_ROUTE;
      const isCustom = Boolean(
        currentRoute &&
          (currentRoute.provider !== defaultRoute.provider ||
            currentRoute.model !== defaultRoute.model ||
            (currentRoute.reasoningEffort || "max") !==
              (defaultRoute.reasoningEffort || "max"))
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
          mutationSeqRef.current += 1;
          const selectSeq = mutationSeqRef.current;
          const optimisticRoute = payload?.reset
            ? null
            : {
                provider: payload.provider,
                model: payload.model,
                reasoningEffort: payload.reasoningEffort || "max",
              };
          // Apply selection optimistically so UI and localStorage respond immediately
          setCurrentRoute(optimisticRoute);
          writeLocalFallbackRoute(activeSessionId, optimisticRoute);
          setEffectiveRoute(optimisticRoute ?? defaultRoute ?? DEFAULT_ROUTE);

          try {
            const res = await fetch("/dsh-subagent-model/select", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                ...payload,
              }),
            });
            if (res.ok) {
              const data = await res.json();
              if (
                data &&
                data.ok &&
                mutationSeqRef.current === selectSeq
              ) {
                const nextCurrent = data.current ?? null;
                setCurrentRoute(nextCurrent);
                writeLocalFallbackRoute(activeSessionId, nextCurrent);
                setEffectiveRoute(
                  data.effective ??
                    nextCurrent ??
                    data.defaultRoute ??
                    DEFAULT_ROUTE
                );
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
            provider: providerId,
            model: modelObj.id,
            reasoningEffort: nextEffort,
          });
        },
        [activeRoute, applySelection]
      );

      const handleSelectEffort = useCallback(
        (effort) => {
          applySelection({
            provider: activeRoute.provider,
            model: activeRoute.model,
            reasoningEffort: effort,
          });
        },
        [activeRoute, applySelection]
      );

      const handleReset = useCallback(() => {
        applySelection({ reset: true });
      }, [applySelection]);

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

      const buttonLabel = `${formatModelShortName(
        activeRoute.model,
        activeModelMeta.modelName
      )} (${activeRoute.reasoningEffort || "max"})`;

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
            title: `Modelo dos subagentes (depth=1..3): ${activeRoute.provider}/${activeRoute.model} (${activeRoute.reasoningEffort || "max"})`,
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
                    "span",
                    {
                      style: {
                        fontSize: "12px",
                        fontWeight: 600,
                        color: "rgba(255, 255, 255, 0.9)",
                      },
                    },
                    "Subagentes (depth 1–3)"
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
