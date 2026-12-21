// Modified for Playwright Edge URL Pilot: site approval and directed tab requests.
import { a as PageHeader, c as check, d as require_client, f as require_react, i as ListItem, l as cross, o as TabItem, p as __toESM, r as Button, s as alert, u as require_jsx_runtime } from "./authToken.js";
import { approvalFor } from "../number-approval.mjs";
//#region src/ui/connect.tsx
var import_react = /* @__PURE__ */ __toESM(require_react());
var import_client = require_client();
var import_jsx_runtime = require_jsx_runtime();
var SUPPORTED_PROTOCOL_VERSION = 4;
var params = new URLSearchParams(window.location.search);
var options = sessionOptions();
var force = params.get("force") === "true";
var appendRequest = params.get("appendRequest");
var requestedTabNumber = params.has("targetTabNumber") ? Number(params.get("targetTabNumber")) : undefined;
var requestedUrl = params.get("targetUrl") ?? undefined;
var openUrl = params.get("openUrl") ?? undefined;
var targeted = requestedTabNumber !== undefined || requestedUrl !== undefined || openUrl !== undefined;
var pilotProof = params.get("pilotProof");
if (params.has("pilotProof")) {
	params.delete("pilotProof");
	window.history.replaceState(null, "", location.pathname + "?" + params);
}
function sessionOptions() {
	let clientName = "unknown";
	try {
		clientName = JSON.parse(params.get("client") || "{}").name || clientName;
	} catch {}
	const tabGroup = params.get("tabGroup") === "false" ? void 0 : {
		title: params.get("tabGroupTitle") ?? void 0,
		color: params.get("tabGroupColor") ?? void 0
	};
	return {
		clientName,
		tabGroup,
		background: params.get("background") === "true"
	};
}
function relayUrlError(relayUrl) {
	if (!relayUrl) return "Missing mcpRelayUrl parameter in URL.";
	try {
		const parsed = new URL(relayUrl);
		if (parsed.protocol !== "ws:" || parsed.username || parsed.password)
			return "Pilot requires a local WebSocket relay.";
		const host = parsed.hostname;
		if (host !== "127.0.0.1" && host !== "[::1]") return `Playwright extension only allows loopback connections (127.0.0.1 or [::1]). Received host: ${host}`;
	} catch (e) {
		return `Invalid mcpRelayUrl parameter in URL: ${relayUrl}. ${e}`;
	}
}
function protocolVersionError() {
	const parsedVersion = parseInt(params.get("protocolVersion") ?? "", 10);
	const requestedVersion = isNaN(parsedVersion) ? 1 : parsedVersion;
	if (requestedVersion > SUPPORTED_PROTOCOL_VERSION) return {
		type: "error",
		versionMismatch: { extensionVersion: chrome.runtime.getManifest().version }
	};
	// Untargeted v2 connections retain the original manual tab picker.
	if (params.has("force") && (!force || params.getAll("force").length !== 1 ||
			requestedTabNumber === undefined || requestedVersion !== 4)) return {
		type: "error", message: "Forced takeover requires one numbered tab and Pilot 0.8.0."
	};
	if ((requestedVersion === 4 && !force) || requestedVersion < (targeted ? 3 : 2)) return {
		type: "error",
		message: "The client uses an unsupported protocol version. Update Playwright MCP or CLI to the latest version."
	};
}
var ConnectApp = () => {
	const [status, setStatus] = (0, import_react.useState)(null);
	const [candidates, setCandidates] = (0, import_react.useState)(null);
	const [appendDetails, setAppendDetails] = (0, import_react.useState)(null);
	const [selection, setSelection] = (0, import_react.useState)({});
	const connect = (0, import_react.useCallback)(async (selection) => {
		setCandidates(null);
		if (targeted)
			selection = { ...selection, targetTabNumber: requestedTabNumber, targetUrl: requestedUrl, openUrl, force };
		const response = await chrome.runtime.sendMessage({
			...(appendRequest ? { type: "allowAppend", nonce: appendRequest, force: selection.force === true, tabIds: selection.tabIds, automatic: selection.automatic, remember: selection.remember } :
				{ type: "connect", options, selection })
		}).catch((e) => ({ error: String(e) }));
		if (response?.success) setStatus({
			type: "connected",
			message: `"${options.clientName}" connected.`
		});
		else setStatus({
			type: "error",
			message: response?.error || `"${options.clientName}" failed to connect.`
		});
	}, []);
	(0, import_react.useEffect)(() => {
		const confirmTarget = async (tab, proof, request, forced = force) => {
			const mode = await approvalFor(tab, proof, request);
			const choice = { tabIds: [tab.id], expectedUrl: tab.url, expectedWindowId: tab.windowId, force: forced };
			if (mode === "automatic") {
				await connect({ ...choice, automatic: true });
			} else {
				setSelection({ ...choice, remember: true });
				setCandidates({ tabs: [tab], groups: [] });
			}
		};
		const start = async () => {
			if (appendRequest) {
				const response = await chrome.runtime.sendMessage({ type: "getAppendApproval", nonce: appendRequest });
				if (!response?.success) {
					setStatus({ type: "error", message: response?.error || "Append request unavailable." });
					return;
				}
				setAppendDetails(response);
				setStatus({ type: "connecting", message: response.openUrl ? `${response.clientName} 请求在后台新建标签页。` : `${response.clientName} 请求追加第 ${response.number} 页。` });
				const request = response.openUrl ? ["open", response.relayUrl, response.openUrl]
					: ["append", response.relayUrl, response.number];
				if (response.force === true) request.push(true);
				await confirmTarget(response.tab, response.proof, request, response.force === true);
				return;
			}
			const relayUrl = params.get("mcpRelayUrl");
			const urlError = relayUrlError(relayUrl);
			if (urlError) {
				setStatus({
					type: "error",
					message: urlError
				});
				return;
			}
			const versionError = protocolVersionError();
			if (versionError) {
				setStatus(versionError);
				return;
			}
			setStatus({
				type: "connecting",
				message: `"${options.clientName}" is trying to connect to the Playwright Extension.`
			});
			const selectors = ["targetTabNumber", "targetUrl", "openUrl"].flatMap(name => params.getAll(name));
			if (selectors.length > 1 || params.has("token") ||
				(requestedTabNumber !== undefined && (!Number.isSafeInteger(requestedTabNumber) || requestedTabNumber < 1)))
				throw new Error("请使用新版 Pilot 并只指定一个有效目标。");
			const registration = await chrome.runtime.sendMessage({
				type: "connectionRequested",
				mcpRelayUrl: relayUrl,
				tabNumber: requestedTabNumber, targetUrl: requestedUrl, openUrl, force
			});
			if (!registration?.success)
				throw new Error(registration?.error || "Failed to register the connection.");
			if (targeted) {
				await confirmTarget(registration.candidate, pilotProof, ["connect", params.toString()]);
				return;
			}
			setCandidates(await chrome.runtime.sendMessage({ type: "getCandidates" }));
		};
		start().catch(error => setStatus({ type: "error", message: String(error) }));
		const keepalive = setInterval(() => void chrome.runtime.sendMessage({ type: "keepalive" }).catch(() => {}), 2e4);
		return () => clearInterval(keepalive);
	}, [connect]);
	const toggleGroup = (groupId) => setSelection(selection.groupId === groupId ? {} : { groupId });
	const toggleTab = (tabId) => {
		if (targeted || appendRequest) {
			setSelection({ ...selection, tabIds: selection.tabIds?.length ? [] : [tabId] });
			return;
		}
		const tabIds = selection.tabIds ?? [];
		setSelection({ tabIds: tabIds.includes(tabId) ? tabIds.filter((id) => id !== tabId) : [...tabIds, tabId] });
	};
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: "page",
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(PageHeader, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", {
			className: "page-header-link",
			href: "manage.html",
			target: "_blank",
			rel: "noreferrer",
			children: "Manage clients"
		}) }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
			className: "card",
			children: [
				status && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusBanner, { status }),
				status?.type === "connecting" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "card-body",
					children: [!appendRequest && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
						className: "warning-banner",
						children: [alert(), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
							"Allowing this connection exposes the entire browser to the client, including any signed-in sessions, cookies, and content in other tabs and windows. Once approved, the client may also be able to reconnect later without showing this dialog again, unless you rotate the token on the ",
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", {
								href: "manage.html",
								target: "_blank",
								rel: "noreferrer",
								children: "Manage clients"
							}),
							" page and then restart the browser."
						] })]
					}), candidates && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
							className: "muted",
							children: [targeted || appendDetails ? "点击 Allow 后将记住这个站点。下次同一站点会自动授权。" : "Select one tab group or some tabs for the client.", !targeted && !appendDetails && options.tabGroup && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_jsx_runtime.Fragment, { children: " You can drag more tabs into the tab group of the client later." })]
						}),
						candidates.groups.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", {
							className: "list-title",
							children: "Tab groups"
						}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
							className: "list",
							children: candidates.groups.map((group) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(GroupItem, {
								group,
								checked: selection.groupId === group.id,
								onClick: () => toggleGroup(group.id)
							}, group.id))
						})] }),
						candidates.tabs.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", {
							className: "list-title",
							children: "Tabs"
						}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
							className: "list",
							children: candidates.tabs.map((tab) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TabItem, {
								tab,
								checked: !!selection.tabIds?.includes(tab.id),
								onClick: () => toggleTab(tab.id)
							}, tab.id))
						})] })
					] })]
				}),
				candidates && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "card-footer",
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
						className: "muted",
						children: selectionSummary(selection)
					}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Button, {
						variant: "primary",
						onClick: () => {
							if (selection.groupId !== undefined || selection.tabIds?.length) void connect(selection);
						},
						children: appendRequest ? "Allow and add tab" : "Allow"
					})]
				})
			]
		})]
	});
};
function selectionSummary(selection) {
	if (selection.groupId !== void 0) return "1 tab group selected.";
	const count = selection.tabIds?.length ?? 0;
	if (count) return count === 1 ? "1 tab selected." : `${count} tabs selected.`;
	return "Select a tab before allowing the connection.";
}
var GROUP_COLORS = {
	grey: "#5f6368",
	blue: "#1a73e8",
	red: "#d93025",
	yellow: "#f9ab00",
	green: "#188038",
	pink: "#d01884",
	purple: "#a142f4",
	cyan: "#007b83",
	orange: "#fa903e"
};
var GroupItem = ({ group, checked, onClick }) => {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ListItem, {
		icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
			className: "tab-favicon group-dot",
			style: { backgroundColor: GROUP_COLORS[group.color] }
		}),
		title: group.title || "Unnamed group",
		subtitle: `Tab group, ${group.tabs.length === 1 ? "1 tab" : `${group.tabs.length} tabs`}`,
		checked,
		onClick
	});
};
var VersionMismatchError = ({ extensionVersion }) => {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
		"Playwright client trying to connect requires newer extension version (current version: ",
		extensionVersion,
		").",
		" ",
		"Update ",
		/* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", {
			href: "https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm",
			target: "_blank",
			rel: "noopener noreferrer",
			children: "Playwright Extension"
		}),
		" from the Chrome Web Store to the latest version.",
		" ",
		"See ",
		/* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", {
			href: "https://github.com/microsoft/playwright/blob/main/packages/extension/README.md",
			target: "_blank",
			rel: "noopener noreferrer",
			children: "installation instructions"
		}),
		" for more details."
	] });
};
var StatusBanner = ({ status }) => {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: `status-banner ${status.type}`,
		children: [
			status.type === "connected" && check(),
			status.type === "error" && cross(),
			"versionMismatch" in status ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(VersionMismatchError, { extensionVersion: status.versionMismatch.extensionVersion }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { children: status.message })
		]
	});
};
var container = document.getElementById("root");
if (container) (0, import_client.createRoot)(container).render(/* @__PURE__ */ (0, import_jsx_runtime.jsx)(ConnectApp, {}));
//#endregion
