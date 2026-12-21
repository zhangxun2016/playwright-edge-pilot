// Modified for Playwright Edge URL Pilot: link to Pilot authorization settings.
import { a as PageHeader, d as require_client, f as require_react, o as TabItem, p as __toESM, r as Button, t as AuthTokenSection, u as require_jsx_runtime } from "./authToken.js";
//#region src/ui/manage.tsx
var import_react = /* @__PURE__ */ __toESM(require_react());
var import_client = require_client();
var import_jsx_runtime = require_jsx_runtime();
var ManageApp = () => {
	const [connections, setConnections] = (0, import_react.useState)([]);
	const loadStatus = async () => {
		const sessions = (await chrome.runtime.sendMessage({ type: "getStatus" })).sessions;
		const loaded = await Promise.all(sessions.map(async ({ id, clientName, tabIds }) => {
			return {
				id,
				clientName,
				tabs: (await Promise.all(tabIds.map((tabId) => chrome.tabs.get(tabId).catch(() => void 0)))).filter((tab) => !!tab)
			};
		}));
		setConnections(loaded);
	};
	(0, import_react.useEffect)(() => {
		loadStatus();
		const reload = () => void loadStatus();
		const events = [
			chrome.tabs.onCreated,
			chrome.tabs.onUpdated,
			chrome.tabs.onRemoved
		];
		for (const event of events) event.addListener(reload);
		return () => {
			for (const event of events) event.removeListener(reload);
		};
	}, []);
	const openTab = async (tab) => {
		await chrome.tabs.update(tab.id, { active: true });
		await chrome.windows.update(tab.windowId, { focused: true });
	};
	const disconnect = async (sessionId) => {
		await chrome.runtime.sendMessage({
			type: "disconnect",
			sessionId
		});
		await loadStatus();
	};
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: "page",
		children: [
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)(PageHeader, { children: (0, import_jsx_runtime.jsx)("a", {
				className: "page-header-link",
				href: "pilot-options.html",
				children: "授权设置"
			}) }),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", {
				className: "section-title",
				children: "Connected clients"
			}),
			connections.map((connection) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
				className: "card connection",
				children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "card-header",
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", {
						className: "card-title",
						children: connection.clientName
					}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
						className: "muted",
						children: connection.tabs.length === 1 ? "1 tab" : `${connection.tabs.length} tabs`
					})] }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Button, {
						variant: "default",
						onClick: () => disconnect(connection.id),
						children: "Disconnect"
					})]
				}), connection.tabs.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
					className: "list",
					children: connection.tabs.map((tab) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TabItem, {
						tab,
						onClick: () => openTab(tab)
					}, tab.id))
				})]
			}, connection.id)),
			!connections.length && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
				className: "card",
				children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
					className: "status-banner empty",
					children: "No clients are connected. To connect a client, start the Playwright CLI or the Playwright MCP server with the --extension flag."
				})
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)(AuthTokenSection, {})
		]
	});
};
var container = document.getElementById("root");
if (container) (0, import_client.createRoot)(container).render(/* @__PURE__ */ (0, import_jsx_runtime.jsx)(ManageApp, {}));
//#endregion
