// Modified for Playwright Edge URL Pilot: tab ownership, background selection and grouping.
import { backupOnUpdate, rememberSite, siteAllowed, webUrl } from "./pilot-settings.mjs";
import { createBackgroundTab, openCandidate } from "./open-page.mjs";
//#region src/chromeListeners.ts
var ChromeListeners = class {
	_listeners = [];
	_enabled = false;
	add(event, listener) {
		this._listeners.push({
			event,
			listener
		});
		if (this._enabled) event.addListener(listener);
	}
	setEnabled(enabled) {
		if (this._enabled === enabled) return;
		this._enabled = enabled;
		for (const { event, listener } of this._listeners) if (enabled) event.addListener(listener);
		else event.removeListener(listener);
	}
};
//#endregion
//#region src/channel.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
var OPEN_TIMEOUT_MS = 5e3;
var Channel = class Channel {
	_ws;
	_closed = false;
	onCommand;
	onClose;
	static async open(url) {
		const ws = new WebSocket(url);
		let timer;
		try {
			await new Promise((resolve, reject) => {
				ws.onopen = () => resolve();
				ws.onerror = () => reject(/* @__PURE__ */ new Error("WebSocket error"));
				timer = setTimeout(() => reject(/* @__PURE__ */ new Error("Connection timeout")), OPEN_TIMEOUT_MS);
			});
		} catch (error) {
			ws.close();
			throw new Error(`Failed to connect to MCP relay: ${error.message}`);
		} finally {
			clearTimeout(timer);
		}
		return new Channel(ws);
	}
	constructor(ws) {
		this._ws = ws;
		this._ws.onmessage = (event) => void this._onMessage(event.data);
		this._ws.onclose = () => this._didClose();
	}
	get closed() {
		return this._closed;
	}
	sendEvent(method, params) {
		this._send({
			method,
			params
		});
	}
	close(reason) {
		this._ws.close(1e3, reason);
		this._didClose();
	}
	async _onMessage(data) {
		let message;
		try {
			message = JSON.parse(data);
		} catch (error) {
			this.close(`Error parsing message: ${error.message}`);
			return;
		}
		try {
			const result = await this.onCommand(message.method, message.params ?? []);
			this._send({
				id: message.id,
				result: result ?? {}
			});
		} catch (error) {
			this._send({
				id: message.id,
				error: error.message
			});
		}
	}
	_send(message) {
		if (this._ws.readyState === WebSocket.OPEN) this._ws.send(JSON.stringify(message));
	}
	_didClose() {
		if (this._closed) return;
		this._closed = true;
		this.onClose?.();
	}
};
//#endregion
//#region src/cdpPolicy.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
var BROWSER_STATE_METHODS = /* @__PURE__ */ new Set([
	"Storage.setCookies",
	"Storage.clearCookies",
	"Network.clearBrowserCookies",
	"Network.clearBrowserCache",
	"Browser.grantPermissions",
	"Browser.resetPermissions",
	"Browser.setPermission",
	"Browser.setDownloadBehavior",
	"Target.createTarget",
	"Target.closeTarget",
	"Target.attachToTarget",
	"Target.activateTarget"
]);
function checkCdpMethod(method) {
	if (BROWSER_STATE_METHODS.has(method)) throw new Error(`${method} is not allowed: it changes the state of the browser, not of the tab`);
}
//#endregion
//#region src/clientSession.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
// Only send the identity of the requested, approved tab, never the window's tab list.
function pilotTabInfo(tab, approvalMs = 0) {
	return { tabId: tab.id, tabNumber: tab.index + 1, windowId: tab.windowId, title: tab.title ?? "", url: tab.url, approvalMs };
}
var ClientSession = class {
	options;
	_channel;
	_registry;
	onClose;
	onAppendTab;
	constructor(channel, registry, options) {
		this.options = options;
		this._channel = channel;
		this._registry = registry;
		this._channel.onCommand = (method, params) => this._handleCommand(method, params);
		this._channel.onClose = () => this.onClose?.();
	}
	close(reason) {
		this._channel.close(reason);
	}
	didInitialize(approved) {
		this._channel.sendEvent("extension.initialized", [approved, { singleTabTransfer: true }]);
	}
	tabClaimed(tab) {
		this._channel.sendEvent("chrome.tabs.onCreated", [tab]);
	}
	tabReleased(tabId) {
		this.debuggerDetached(tabId, "target_closed");
	}
	tabClosed(tabId, removeInfo) {
		this._channel.sendEvent("chrome.tabs.onRemoved", [tabId, removeInfo]);
	}
	debuggerDetached(tabId, reason) {
		this._channel.sendEvent("chrome.debugger.onDetach", [{ tabId }, reason]);
	}
	cdpEvent(source, method, params) {
		this._channel.sendEvent("chrome.debugger.onEvent", [
			source,
			method,
			params
		]);
	}
	async _handleCommand(method, params) {
		switch (method) {
			case "pilot.requestOpenTab": return await this.onAppendTab(undefined, params[1], webUrl(params[0]).href);
			case "pilot.requestAppendTab": {
				if (params.length > 3 || (params.length === 3 && typeof params[2] !== "boolean"))
					throw new Error("Invalid forced takeover flag.");
				return await this.onAppendTab(params[0], params[1], undefined, params[2]);
			}
			case "pilot.cancelTakeover": return await this.cancelTakeover();
			case "pilot.commitTransfer": return this._registry.commitTransfer(this, ...params);
			case "pilot.verifyTab": {
				const [tabId, number, transferId] = params;
				if (transferId !== undefined) return await this._registry.verifyTransfer(this, tabId, transferId, number);
				const label = await this._ownedTab({ tabId }).label;
				const tab = await chrome.tabs.get(tabId);
				this._ownedTab({ tabId });
				// The position was checked before claiming the tab. Joining this
				// session's group can change it, never look up the old slot again.
				const grouped = label && label.id === tab.groupId;
				if ((!grouped && number !== null && tab.index !== number - 1) || tab.pendingUrl || !/^https?:/.test(tab.url ?? ""))
					throw new Error("The requested Edge tab moved or is unavailable.");
				const info = pilotTabInfo(tab);
				if (grouped) info.groupColor = label.color;
				return info;
			}
			case "chrome.debugger.attach": {
				const [target, requiredVersion] = params;
				return await this._ownedTab(target).attach(requiredVersion);
			}
			case "chrome.debugger.detach": {
				const [target] = params;
				return await this._ownedTab(target).detach();
			}
			case "chrome.debugger.sendCommand": {
				const [target, cdpMethod, cdpParams] = params;
				checkCdpMethod(cdpMethod);
				return await this._ownedTab(target).sendCommand(target.sessionId, cdpMethod, cdpParams);
			}
			case "chrome.tabs.create": {
				const [{ url, active }] = params;
				const tab = await chrome.tabs.create({
					url,
					active
				});
				if (!this._channel.closed) this._registry.claim(tab, this, { announce: false });
				return tab;
			}
			case "chrome.tabs.remove": {
				const tabIds = [params[0]].flat();
				for (const tabId of tabIds) this._ownedTab({ tabId });
				return await chrome.tabs.remove(tabIds);
			}
		}
		throw new Error(`Unknown method: ${method}`);
	}
	_ownedTab(target) {
		const tab = target?.tabId !== void 0 && target.targetId === void 0 && target.extensionId === void 0 ? this._registry.ownedTab(target.tabId) : void 0;
		if (tab?.session !== this) throw new Error(`Tab ${target?.tabId} is not owned by this client`);
		return tab;
	}
};
//#endregion
//#region src/connectionBroker.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
var KEEPALIVE_INTERVAL_MS = 2e4;
var ConnectionBroker = class {
	_registry;
	_groups;
	_picker;
	_listeners;
	_relayUrls = /* @__PURE__ */ new Map();
	_sessions = /* @__PURE__ */ new Map();
	_lastSessionId = 0;
	_appendRequests = new Map();
	_keepaliveTimer;
	constructor(registry, groups, picker, listeners) {
		this._registry = registry;
		this._groups = groups;
		this._picker = picker;
		this._listeners = listeners;
		listeners.add(chrome.tabs.onRemoved, (tabId) => {
			const pending = this._relayUrls.get(tabId);
			this._relayUrls.delete(tabId);
			// An approved connection consumes the entry before closing its own page.
			// Only a pending picker needs to notify the waiting MCP client.
			if (pending) void this._cancelPending(pending.relayUrl).catch(() => {});
			for (const request of this._appendRequests.values()) {
				if (request.approvalTabId === tabId) request.reject(new Error("Append approval was closed."));
			}
			this._didChangeActivity();
		});
	}
	async _cancelPending(relayUrl) {
		const url = new URL(relayUrl);
		if (url.protocol !== "ws:" || url.username || url.password ||
			!["127.0.0.1", "[::1]"].includes(url.hostname) || !url.pathname.startsWith("/extension/")) return;
		const channel = await Channel.open(relayUrl);
		channel.close("Edge Pilot approval page closed before confirmation.");
	}
	async request(connectTabId, relayUrl, number, targetUrl, openUrl, force = false) {
		if (typeof force !== "boolean" || (force && number === undefined))
			throw new Error("Forced takeover requires a numbered target.");
		if ([number, targetUrl, openUrl].filter(value => value !== undefined).length > 1)
			throw new Error("Only one Edge target is allowed.");
		const pending = { relayUrl, number, targetUrl, openUrl, force, started: performance.now() };
		this._relayUrls.set(connectTabId, pending);
		this._didChangeActivity();
		await this._registry.reserve(connectTabId);
		await this._groups.ungroup(connectTabId);
		if (number !== undefined) {
			const candidate = await this._picker.numberedCandidate(connectTabId, number, force);
			if (force) pending.snapshot = this._registry.snapshot(candidate);
			return { candidate };
		}
		if (targetUrl !== undefined)
			return { candidate: await this._picker.urlCandidate(targetUrl) };
		if (openUrl !== undefined)
			return { candidate: openCandidate((await chrome.tabs.get(connectTabId)).windowId, openUrl) };
	}
	async connect(connectTabId, options, selection) {
		const { relayUrl, started, number, targetUrl, openUrl, force, snapshot } = this._relayUrls.get(connectTabId) ?? {};
		if (!relayUrl) throw new Error("Pending client connection closed");
		if ((selection.force ?? false) !== force || selection.targetTabNumber !== number || selection.targetUrl !== targetUrl || selection.openUrl !== openUrl)
			throw new Error("The requested Edge target changed.");
		const approvalMs = Math.round(performance.now() - started);
		this._relayUrls.delete(connectTabId);
		this._registry.unreserve(connectTabId);
		const session = new ClientSession(await Channel.open(relayUrl).catch((error) => {
			this._didChangeActivity();
			throw error;
		}), this._registry, options);
		const sessionId = ++this._lastSessionId;
		this._sessions.set(sessionId, session);
		session.id = sessionId;
		session.onAppendTab = (number, proof, openUrl, force) => this._requestAppend(sessionId, session, number, relayUrl, proof, openUrl, force);
		session.cancelTakeover = async () => {
			const request = this._appendRequests.get(sessionId);
			if (request?.force) request.reject(new Error("Forced takeover cancelled."));
			return await this._registry.abortTransfer(session);
		};
		this._didChangeActivity();
		session.onClose = () => {
			session.disconnected = true;
			this._sessions.delete(sessionId);
			this._appendRequests.get(sessionId)?.reject(new Error("The pilot session disconnected."));
			this._didChangeActivity();
			session.cleanup = this._registry.releaseAll(session).finally(() =>
				this._groups.release(session)).catch(error => console.warn("Pilot 断开连接时未完成清理。", error));
		};
		try {
			const targeted = selection.targetTabNumber !== undefined || selection.openUrl !== undefined || selection.targetUrl !== undefined;
			this._groups.register(session, targeted);
			const active = () => this._sessions.get(sessionId) === session;
			const tabs = await this._picker.apply(selection, session, connectTabId, active, snapshot);
			if (targeted && !force && selection.remember) await rememberSite(selection.expectedUrl);
			await this._show(tabs, connectTabId, targeted || options.background);
			if (!active()) throw new Error("The pilot session disconnected.");
			session.didInitialize(targeted ? { ...pilotTabInfo(tabs[0], approvalMs), openUrl: selection.openUrl, ...this._registry.receipt(session, snapshot) } : undefined);
		} catch (error) {
			// A WebSocket close reason is limited to 123 UTF-8 bytes.
			session.close(new TextEncoder().encode(error.message).length <= 123 ? error.message : "Pilot connection failed.");
			throw error;
		}
	}
	async _requestAppend(sessionId, session, number, relayUrl, proof, openUrl, force = false) {
		if (typeof force !== "boolean" || (force && openUrl)) throw new Error("Invalid forced takeover.");
		if (!openUrl && (!Number.isSafeInteger(number) || number < 1))
			throw new Error("Use a positive Edge tab number.");
		if (this._appendRequests.has(sessionId))
			throw new Error("An append approval is already pending for this session.");

		const request = { session, number, openUrl, relayUrl, proof, force, nonce: crypto.randomUUID() };
		const approval = new Promise((resolve, reject) => {
			request.resolve = resolve;
			request.reject = (error) => {
				request.cancelled = true;
				reject(error);
			};
		});
		// Approval may expire or be cancelled while the confirmation tab is opening.
		void approval.catch(() => {});
		this._appendRequests.set(sessionId, request);
		const timer = setTimeout(() => request.reject(new Error("Append approval expired.")), 45_000);
		try {
			const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
			const tab = openUrl ? openCandidate(tabs[0]?.windowId, openUrl)
				: tabs.sort((a, b) => a.index - b.index)[number - 1];
			if (tab && !force && !this._registry.isMoving(tab.id) && this._registry.ownerOf(tab.id) === session) {
				if (tab.pendingUrl || !/^https?:/.test(tab.url ?? ""))
					throw new Error("The requested Edge tab is unavailable or navigating.");
				return { ...pilotTabInfo(tab), alreadyShared: true };
			}
			if (!tab || !this._registry.available(tab.id, force) || tab.pendingUrl || !/^https?:/.test(tab.url ?? ""))
				throw new Error(`Tab ${number} is unavailable in the current Edge window.`);
			if (force) request.snapshot = this._registry.snapshot(tab);
			if (request.cancelled || this._sessions.get(sessionId) !== session)
				throw new Error("The append request is no longer active.");

			request.target = tab;
			request.started = performance.now();
			const url = new URL(chrome.runtime.getURL("connect.html"));
			url.searchParams.set("appendRequest", request.nonce);
			request.approvalTab = chrome.tabs.create({ windowId: tab.windowId, url: url.href, active: false })
				.then(async (approvalTab) => {
					request.approvalTabId = approvalTab.id;
					await this._registry.reserve(approvalTab.id);
					return approvalTab;
				});
			await request.approvalTab;
			return await approval;
		} finally {
			clearTimeout(timer);
			this._appendRequests.delete(sessionId);
			if (request.approvalTabId !== undefined) {
				const tab = await chrome.tabs.get(request.approvalTabId).catch(() => undefined);
				if (!tab?.pendingUrl && tab?.url === chrome.runtime.getURL(`connect.html?appendRequest=${request.nonce}`))
					await chrome.tabs.remove(tab.id).catch(() => {});
				this._registry.unreserve(request.approvalTabId);
			}
		}
	}
	async appendApproval(sender, nonce, selectedIds, automatic = false, remember = false, force = false) {
		const entry = [...this._appendRequests].find(([, request]) => request.nonce === nonce);
		if (!entry || sender.frameId !== 0 || sender.url !== chrome.runtime.getURL(`connect.html?appendRequest=${nonce}`))
			throw new Error("This append request is unavailable.");
		const [sessionId, request] = entry;
		const approvalTab = await request.approvalTab;
		if (request.cancelled || !approvalTab || sender.tab?.id !== approvalTab.id || this._appendRequests.get(sessionId) !== request ||
			this._sessions.get(sessionId) !== request.session)
			throw new Error("This append request is unavailable.");
		if (selectedIds === undefined)
			return { tab: request.target, number: request.number, clientName: request.session.options.clientName,
				relayUrl: request.relayUrl, proof: request.proof, openUrl: request.openUrl, force: request.force };
		if (force !== request.force || request.processing || selectedIds.length !== 1 || selectedIds[0] !== request.target.id)
			throw new Error("Select the requested tab once before approving.");
		request.processing = true;
		try {
			const active = () => !request.cancelled && this._appendRequests.get(sessionId) === request &&
				this._sessions.get(sessionId) === request.session;
			await checkApproval(request.target.url, automatic, remember);
			let tab;
			if (request.openUrl) {
				tab = await createBackgroundTab(request.target, this._registry, active);
				await checkApproval(request.target.url, automatic, remember);
			} else {
				const tabs = await chrome.tabs.query({ windowId: request.target.windowId });
				tab = tabs.filter((item) => item.id !== approvalTab.id).sort((a, b) => a.index - b.index)[request.number - 1];
				if (!matchesNumberedTab(tab, request.target.id, request.target.url))
					throw new Error("The requested Edge tab changed or is no longer available.");
			}
			if (request.force) {
				if (!active()) throw new Error("Forced takeover cancelled.");
				this._groups.requireExplicitApproval(request.session);
				await this._registry.takeNumbered(tab, request.session, request.snapshot, active, remember);
				request.resolve({ ...pilotTabInfo(tab, Math.round(performance.now() - request.started)),
					...this._registry.receipt(request.session, request.snapshot) });
				return;
			}
			if (!active() || !this._registry.isFree(tab.id))
				throw new Error("The requested Edge tab is no longer available.");
			this._groups.requireExplicitApproval(request.session);
			this._registry.claim(tab, request.session);
			if (remember) {
				try { await rememberSite(request.target.url); }
				catch (error) {
					if (this._registry.ownerOf(tab.id) === request.session) await this._registry.release(tab.id);
					throw error;
				}
			}
			request.resolve({ ...pilotTabInfo(tab, Math.round(performance.now() - request.started)), openUrl: request.openUrl });
		} catch (error) {
			request.reject(error);
			throw error;
		}
	}
	disconnect(sessionId) {
		const session = this._sessions.get(sessionId);
		session?.close("User disconnected");
		return session?.cleanup;
	}
	status() {
		return [...this._sessions].map(([id, session]) => ({
			id,
			clientName: session.options.clientName,
			tabIds: this._registry.tabIdsOf(session)
		}));
	}
	_didChangeActivity() {
		this._listeners.setEnabled(this._sessions.size > 0 || this._relayUrls.size > 0);
		if (this._sessions.size && !this._keepaliveTimer) this._keepaliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_INTERVAL_MS);
		else if (!this._sessions.size) {
			clearInterval(this._keepaliveTimer);
			this._keepaliveTimer = void 0;
		}
	}
	async _show(tabs, connectTabId, background) {
		const [firstTab] = tabs;
		if (firstTab && !background) await Promise.all([chrome.tabs.update(firstTab.id, { active: true }), chrome.windows.update(firstTab.windowId, { focused: true })]).catch(() => {});
		if (!tabs.some((tab) => tab.id === connectTabId)) {
			const approval = await chrome.tabs.get(connectTabId).catch(() => undefined);
			if (!approval?.pendingUrl && approval?.url?.startsWith(chrome.runtime.getURL("connect.html?")))
				await chrome.tabs.remove(connectTabId).catch(() => {});
		}
	}
};
//#endregion
//#region src/tabGroupManager.ts
var CLIENT_COLORS = [
	"green",
	"blue",
	"purple",
	"orange",
	"pink",
	"cyan",
	"yellow",
	"red"
];
var ORPHAN_COLOR = "grey";
var STORAGE_KEY = "pilotGroupCleanup";
var ClientTabGroup = class {
	color;
	groupId;
	explicitOnly;
	// An existing group belongs to the user. Only undo Pilot's additions.
	_borrowed;
	_title;
	_defaultTitle;
	constructor(title, defaultTitle, color, explicitOnly) {
		this._title = title;
		this._defaultTitle = defaultTitle;
		this.color = color;
		this.explicitOnly = explicitOnly;
	}
	rememberGroup(group, legacy = false) {
		this.groupId = group.id;
		this._borrowed = {
			style: { title: group.title ?? "", color: group.color },
			added: new Set(), legacy
		};
	}
	forgetGroup() {
		this.groupId = undefined;
		this._borrowed = undefined;
	}
	cleanupState() {
		if (this.groupId === undefined) return;
		if (!this._borrowed) return { groupId: this.groupId };
		return { groupId: this.groupId, style: this._borrowed.style, tabIds: [...this._borrowed.added] };
	}
	// Only a verified transfer may move a member out of a different active Pilot group.
	async add(tab, sourceGroup) {
		return changeGroups(async () => {
			const current = await chrome.tabs.get(tab.id);
			if (current.windowId !== tab.windowId || (this.explicitOnly && current.pinned)) return;
			const existing = this.groupId;
			if (existing !== undefined && current.groupId === existing) {
				if (this._borrowed?.legacy) this._borrowed.added.add(tab.id);
				return chrome.tabGroups.get(existing);
			}
			const title = this._title ?? this._defaultTitle;
			if (sourceGroup !== undefined && current.groupId >= 0 && current.groupId !== sourceGroup)
				throw new Error("The source group changed during takeover.");
			if (this.explicitOnly && current.groupId >= 0 && sourceGroup === undefined) {
				// Only reuse a disconnected Pilot group. Its other members
				// are not claimed by restoring the visual label.
				const previous = await chrome.tabGroups.get(current.groupId);
				if (previous.color !== ORPHAN_COLOR || previous.title !== title) return;
				if (existing === undefined) {
					this.rememberGroup(previous, true);
					this._borrowed.added.add(tab.id);
					return chrome.tabGroups.update(previous.id, { color: this.color, title });
				}
			}
			if (this.explicitOnly && existing !== undefined) {
				const members = await chrome.tabs.query({ groupId: existing });
				if (!members.length || members[0].windowId !== current.windowId) return;
				// Place only the approved tab at the tail. Removing a tab
				// from the left shifts the last member one position left.
				const last = Math.max(...members.map(member => member.index));
				const index = current.index < last ? last : last + 1;
				if (current.index !== index) await chrome.tabs.move(tab.id, { index });
			}
			this.groupId = await chrome.tabs.group({
				...(existing === undefined ? { createProperties: { windowId: current.windowId } } : { groupId: existing }),
				tabIds: [tab.id]
			});
			this._borrowed?.added.add(tab.id);
			if (existing !== undefined) return chrome.tabGroups.get(existing);
			return chrome.tabGroups.update(this.groupId, { color: this.color, title });
		});
	}
	async adopt(groupId) {
		const style = this._title === undefined ? { color: this.color } : { color: this.color, title: this._title };
		await changeGroups(async () => {
			if (this.groupId === undefined) this.rememberGroup(await chrome.tabGroups.get(groupId));
			await chrome.tabGroups.update(groupId, style);
		});
	}
};
var TabGroupManager = class {
	ready;
	_registry;
	_groups = /* @__PURE__ */ new Map();
	constructor(registry, listeners) {
		this._registry = registry;
		this.ready = this._releasePreviousGroups();
		this._registry.moveTransferred = (tx, tab) => this._moveTransferred(tx, tab);
		this._registry.restoreGroup = (tx, tab) => this._restoreGroup(tx, tab);
		this._registry.onTabClaimed = (tab, session) => this._moveIntoGroup(tab, session).catch(() => undefined);
		listeners.add(chrome.tabs.onUpdated, (tabId, changeInfo, tab) => {
			if (changeInfo.groupId !== void 0) this._onTabChangedGroup(tab);
		});
		listeners.add(chrome.tabGroups.onRemoved, (removed) => {
			const session = this._sessionOfGroup(removed.id);
			if (!session) return;
			this._groups.get(session).forgetGroup();
			this._recordClientGroups();
		});
	}
	register(session, explicitOnly = false) {
		const options = session.options.tabGroup;
		if (!options) return;
		const color = options.color ?? this._firstFreeColor();
		if (!CLIENT_COLORS.includes(color)) throw new Error(`Unsupported tab group color "${color}". Use one of: ${CLIENT_COLORS.join(", ")}.`);
		this._groups.set(session, new ClientTabGroup(options.title, `Playwright · ${session.options.clientName}`, color, explicitOnly));
	}
	requireExplicitApproval(session) {
		const group = this._groups.get(session);
		if (group) group.explicitOnly = true;
	}
	async adopt(groupId, session) {
		const group = this._groups.get(session);
		if (!group) return;
		await group.adopt(groupId);
		await this._recordClientGroups();
	}
	async release(session) {
		const group = this._groups.get(session);
		if (!group) return;
		this._groups.delete(session);
		// Queue cleanup behind any pending move. Resolve the group ID only
		// when it runs, before a new connection can reuse the same tabs.
		await changeGroups(() => releaseGroup(group.cleanupState()));
		await this._recordClientGroups();
	}
	async unclaimedGroups() {
		return (await chrome.tabGroups.query({})).filter((group) => !this._sessionOfGroup(group.id));
	}
	async ungroup(tabId) {
		await changeGroups(() => chrome.tabs.ungroup(tabId)).catch(() => {});
	}
	async _moveIntoGroup(tab, session) {
		const group = this._groups.get(session);
		if (!group) return;
		const previous = group.groupId;
		const label = await group.add(tab).catch(() => undefined);
		if (group.groupId !== previous || group._borrowed) await this._recordClientGroups();
		return label;
	}
	async _moveTransferred(tx, tab) {
		const from = this._groups.get(tx.previous.session);
		const to = this._groups.get(tx.session);
		const grouped = tab.groupId >= 0;
		// A borrowed personal group's original members and pinned tabs stay put.
		if (tab.pinned || (grouped && (from?.groupId !== tab.groupId ||
				(from._borrowed && !from._borrowed.added.has(tab.id))))) return;
		if (!to || (to.groupId !== undefined && !(await chrome.tabs.query({ groupId: to.groupId }))
				.some(t => t.windowId === tab.windowId))) {
			if (grouped) throw new Error("Cannot move this page to the destination group in its window.");
			return;
		}
		tx.groupChanged = true;
		const label = await to.add(tab, tab.groupId ?? -1);
		tx.destinationGroup = to.groupId;
		if (!label || label.id !== to.groupId) throw new Error("Failed to join the destination Pilot group.");
		if (grouped && !(await chrome.tabs.query({ groupId: tab.groupId })).length && from.groupId === tab.groupId)
			from.forgetGroup();
		await this._recordClientGroups();
		return label;
	}
	async _restoreGroup(tx, tab) {
		const source = this._groups.get(tx.previous.session);
		if (!tx.groupChanged || tab.pinned) return;
		const dest = this._groups.get(tx.session);
		const destination = tx.destinationGroup ?? dest?.groupId;
		if (tab.groupId >= 0 && tab.groupId !== destination && tab.groupId !== tx.tab.groupId)
			throw new Error("The page moved to another group.");
		if (tab.groupId === tx.tab.groupId && tab.index === tx.tab.index) return tx.previous.label;
		let label;
		if (tx.tab.groupId >= 0 && source) {
			if (source.groupId !== undefined && !(await chrome.tabs.query({ groupId: source.groupId })).length)
				source.forgetGroup();
			label = await source.add(tab, tab.groupId ?? -1);
			if (!label) throw new Error("Failed to restore the original group.");
		} else if (tab.groupId >= 0) {
			await changeGroups(() => chrome.tabs.ungroup(tab.id));
		}
		dest?._borrowed?.added.delete(tab.id);
		await this._recordClientGroups();
		return label;
	}
	async _onTabChangedGroup(tab) {
		const tabId = tab.id;
		if (this._registry.isMoving(tabId)) return;
		await pendingGroupChanges;
		if (this._registry.isMoving(tabId)) return;
		const groupOwner = this._sessionOfGroup(tab.groupId);
		const owner = this._registry.ownerOf(tabId);
		if (groupOwner === owner) return;
		// Dragging another tab into a targeted group does not authorize it.
		if (this._groups.get(groupOwner)?.explicitOnly) return;
		// Moving from an old group may emit an intermediate ungroup event.
		// Only act on the final membership, after the queued move and join.
		const current = await chrome.tabs.get(tabId).catch(() => undefined);
		if (!current || this._registry.isMoving(tabId) || current.groupId !== tab.groupId || this._registry.ownerOf(tabId) !== owner) return;
		if (groupOwner && this._registry.isReserved(tabId)) await this.ungroup(tabId);
		else if (groupOwner) await this._registry.transfer(current, groupOwner);
		else if (this._groups.has(owner)) await this._registry.release(tabId);
	}
	_sessionOfGroup(groupId) {
		if (groupId === undefined) return;
		for (const [session, group] of this._groups) if (group.groupId === groupId) return session;
	}
	_firstFreeColor() {
		const used = new Set([...this._groups.values()].map((group) => group.color));
		return CLIENT_COLORS.find((color) => !used.has(color)) ?? CLIENT_COLORS[0];
	}
	async _recordClientGroups() {
		const groups = [...this._groups.values()].map(group => group.cleanupState()).filter(Boolean);
		await chrome.storage.session.set({ [STORAGE_KEY]: groups });
	}
	async _releasePreviousGroups() {
		const { [STORAGE_KEY]: groups = [] } = await chrome.storage.session.get(STORAGE_KEY);
		for (const group of groups)
			await changeGroups(() => releaseGroup(group)).catch(error => console.warn("Pilot 未能取消上次会话的组合。", error));
		await chrome.storage.session.remove(STORAGE_KEY);
	}
};
// Limit cleanup to the exact group. Re-query on each drag retry so a tab
// moved elsewhere by the user stays in its new group.
async function releaseGroup(state) {
	if (!Number.isSafeInteger(state?.groupId) || state.groupId < 0) return;
	const { groupId, style, tabIds } = state;
	const members = await chrome.tabs.query({ groupId });
	const added = tabIds && new Set(tabIds);
	const ids = members.filter(tab => !added || added.has(tab.id)).map(tab => tab.id);
	if (ids.length) await chrome.tabs.ungroup(ids);
	if (style && members.length > ids.length) await chrome.tabGroups.update(groupId, style);
}
var pendingGroupChanges = Promise.resolve();
function changeGroups(change) {
	const result = pendingGroupChanges.then(() => retryOnDrag(change));
	pendingGroupChanges = result.catch(() => {});
	return result;
}
async function retryOnDrag(action) {
	for (const delay of [
		100,
		200,
		400,
		800
	]) try {
		return await action();
	} catch (error) {
		if (!error?.message?.includes("user may be dragging a tab")) throw error;
		await new Promise((resolve) => setTimeout(resolve, delay));
	}
	return await action();
}
//#endregion
//#region src/ownedTab.ts
var NON_DEBUGGABLE_SCHEMES = [
	"chrome:",
	"edge:",
	"devtools:"
];
var REANNOUNCE_DELAY_MS = 150;
var REANNOUNCE_COOLDOWN_MS = 3e3;
function isDebuggableUrl(url) {
	return !NON_DEBUGGABLE_SCHEMES.some((scheme) => url?.startsWith(scheme));
}
var OwnedTab = class {
	tabId;
	session;
	_announced;
	_attached = false;
	_disposed = false;
	_lastReannounceTime = 0;
	constructor(tab, session, announce) {
		this.tabId = tab.id;
		this.session = session;
		this._announced = !announce;
		this._announce(tab);
	}
	async attach(requiredVersion) {
		this._attaching = chrome.debugger.attach({ tabId: this.tabId }, requiredVersion);
		try { await this._attaching; } finally { this._attaching = undefined; }
		if (this._disposed) {
			await this._detachDebugger();
			throw new Error("This tab was released during attachment.");
		}
		this._setAttached(true);
	}
	async detach() {
		this._setAttached(false);
		await chrome.debugger.detach({ tabId: this.tabId });
	}
	async sendCommand(cdpSessionId, method, params) {
		const target = cdpSessionId ? {
			tabId: this.tabId,
			sessionId: cdpSessionId
		} : { tabId: this.tabId };
		return await chrome.debugger.sendCommand(target, method, params);
	}
	async dispose() {
		this._disposed = true;
		if (this._attaching) await this._attaching.catch(() => {});
		if (this._detaching) await this._detaching;
		if (!this._attached) return;
		this._setAttached(false);
		await this._detachDebugger();
	}
	didNavigate(tab) {
		if (this._attached) showBadge(this.tabId, true);
		this._announce(tab);
	}
	didReceiveDebuggerEvent(source, method, params) {
		if (this._attached) this.session.cdpEvent(source, method, params);
	}
	didDetachDebugger(reason) {
		this._setAttached(false);
		this.session.debuggerDetached(this.tabId, reason);
		if (reason === "target_closed") this._reannounceLater();
	}
	_reannounceLater() {
		const now = Date.now();
		if (now - this._lastReannounceTime < REANNOUNCE_COOLDOWN_MS) return;
		this._lastReannounceTime = now;
		setTimeout(async () => {
			const tab = await chrome.tabs.get(this.tabId).catch(() => void 0);
			if (tab && !this._disposed) this._announce(tab);
		}, REANNOUNCE_DELAY_MS);
	}
	_announce(tab) {
		if (this._announced || !isDebuggableUrl(tab.url)) return;
		this._announced = true;
		this.session.tabClaimed(tab);
	}
	_setAttached(attached) {
		this._attached = attached;
		if (!attached) this._announced = false;
		showBadge(this.tabId, attached);
	}
	async _detachDebugger() {
		this._detaching = chrome.debugger.detach({ tabId: this.tabId }).catch(() => {});
		await this._detaching;
	}
};
async function detachDebuggersOfPreviousServiceWorker() {
	const targets = await chrome.debugger.getTargets();
	await Promise.all(targets.map(async ({ tabId, attached }) => {
		if (tabId === void 0 || !attached) return;
		await chrome.debugger.detach({ tabId }).then(() => showBadge(tabId, false), () => {});
	}));
}
function showBadge(tabId, attached) {
	const updates = attached ? [
		chrome.action.setBadgeText({
			tabId,
			text: "✓"
		}),
		chrome.action.setBadgeBackgroundColor({
			tabId,
			color: "#4CAF50"
		}),
		chrome.action.setTitle({
			tabId,
			title: "Connected to Playwright client"
		})
	] : [chrome.action.setBadgeText({
		tabId,
		text: ""
	}), chrome.action.setTitle({
		tabId,
		title: ""
	})];
	Promise.all(updates).catch(() => {});
}
//#endregion
//#region src/tabPicker.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
async function checkApproval(url, automatic, remember) {
	webUrl(url);
	if (automatic === true && !remember) {
		if (!await siteAllowed(url)) throw new Error("Automatic approval is no longer enabled for this site.");
	} else if (remember !== true || automatic) {
		throw new Error("The signed request has not been approved.");
	}
}
// A numbered request selects a tab, not a route within the approved site.
// The window, tab ID, position and site must still match before grouping.
function matchesNumberedTab(tab, id, url) {
	return tab?.id === id && !tab.pendingUrl && webUrl(tab.url).origin === webUrl(url).origin;
}
var TabPicker = class {
	_registry;
	_groups;
	constructor(registry, groups) {
		this._registry = registry;
		this._groups = groups;
	}
	async candidates() {
		const [allTabs, groups] = await Promise.all([chrome.tabs.query({}), this._groups.unclaimedGroups()]);
		const isFree = (tab) => this._registry.isFree(tab.id);
		return {
			groups: groups.map((group) => ({
				id: group.id,
				title: group.title ?? "",
				color: group.color,
				tabs: allTabs.filter((tab) => tab.groupId === group.id)
			})).filter((group) => group.tabs.every(isFree)),
			tabs: allTabs.filter((tab) => isFree(tab) && isDebuggableUrl(tab.url))
		};
	}
	async apply(selection, session, connectTabId, active, snapshot) {
		const tabs = await this._selectedTabs(selection, session, connectTabId, active);
		if (!active()) throw new Error("The pilot session disconnected.");
		if (snapshot) await this._registry.takeNumbered(tabs[0], session, snapshot, active, selection.remember);
		else for (const tab of tabs) this._registry.claim(tab, session);
		return tabs;
	}
	async numberedCandidate(connectTabId, number, force = false) {
		if (!Number.isSafeInteger(number) || number < 1)
			throw new Error("Specify a positive Edge tab number.");
		const { windowId } = await chrome.tabs.get(connectTabId);
		const tabs = await chrome.tabs.query({ windowId });
		const tab = tabs.filter(t => t.id !== connectTabId).sort((a, b) => a.index - b.index)[number - 1];
		if (!tab || !this._registry.available(tab.id, force) || tab.pendingUrl || !/^https?:/.test(tab.url ?? ""))
			throw new Error(`Tab ${number} is unavailable in this Edge window.`);
		return tab;
	}
	async urlCandidate(url) {
		const target = webUrl(url);
		const matches = (await chrome.tabs.query({})).filter(tab => tab.url === target.href);
		if (matches.length !== 1 || !this._registry.isFree(matches[0].id) || matches[0].pendingUrl)
			throw new Error("Expected exactly one available Edge tab with the target URL.");
		return matches[0];
	}
	async _selectedTabs(selection, session, connectTabId, active) {
		const { targetTabNumber, targetUrl, openUrl, expectedUrl, expectedWindowId, automatic, remember } = selection;
		if (targetTabNumber !== undefined || targetUrl !== undefined || openUrl !== undefined) {
			if (selection.tabIds?.length !== 1)
				throw new Error("Select the requested tab before approving.");
			await checkApproval(expectedUrl, automatic, remember);
			if (openUrl !== undefined) {
				const candidate = openCandidate((await chrome.tabs.get(connectTabId)).windowId, openUrl);
				if (candidate.windowId !== expectedWindowId || candidate.url !== expectedUrl || selection.tabIds[0] !== candidate.id)
					throw new Error("The requested window or URL changed.");
				const tab = await createBackgroundTab(candidate, this._registry, active);
				await checkApproval(expectedUrl, automatic, remember);
				return [tab];
			}
			const tab = targetUrl !== undefined ? await this.urlCandidate(targetUrl)
				: await this.numberedCandidate(connectTabId, targetTabNumber, selection.force);
			const matches = targetUrl !== undefined
				? tab.id === selection.tabIds[0] && tab.url === expectedUrl
				: matchesNumberedTab(tab, selection.tabIds[0], expectedUrl);
			if (tab.windowId !== expectedWindowId || !matches)
				throw new Error("The requested Edge tab changed or is no longer available.");
			return [tab];
		}

		if (selection.groupId !== void 0) {
			const { groups } = await this.candidates();
			const group = groups.find((group) => group.id === selection.groupId);
			if (!group) throw new Error("This tab group is already connected to another client");
			await this._groups.adopt(group.id, session);
			return group.tabs;
		}
		if (selection.tabIds?.length) return await Promise.all(selection.tabIds.map((tabId) => chrome.tabs.get(tabId)));
		throw new Error("Select an existing tab before approving the connection.");
	}
};
//#endregion
//#region src/tabRegistry.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
const TRANSFER_TIMEOUT_MS = 20000;
var TabRegistry = class {
	ready = detachDebuggersOfPreviousServiceWorker();
	_tabs = /* @__PURE__ */ new Map();
	_reservedTabIds = /* @__PURE__ */ new Set();
	onTabClaimed;
	constructor(listeners) {
		listeners.add(chrome.tabs.onCreated, (tab) => this._onTabCreated(tab));
		listeners.add(chrome.tabs.onRemoved, (tabId, removeInfo) => this._onTabRemoved(tabId, removeInfo));
		listeners.add(chrome.tabs.onUpdated, (tabId, changeInfo, tab) => {
			if (changeInfo.url !== void 0) this._tabs.get(tabId)?.didNavigate(tab);
		});
		listeners.add(chrome.debugger.onEvent, (source, method, params) => {
			this._tabs.get(source.tabId)?.didReceiveDebuggerEvent(source, method, params);
		});
		listeners.add(chrome.debugger.onDetach, (source, reason) => {
			this._tabs.get(source.tabId)?.didDetachDebugger(reason);
		});
	}
	// Hold the tab across detach, the new client's CDP attach and group verification.
	// The original OwnedTab object identifies this ownership, even if names are equal.
	_moving = new Map();
	isMoving(id) {
		return this._moving.has(id);
	}
	available(id, force) {
		if (this.isMoving(id)) throw new Error("This Edge tab is being transferred.");
		return this.isFree(id) || (force === true && !this.isReserved(id) && !!this.ownerOf(id));
	}
	snapshot(tab) {
		return { id: tab.id, windowId: tab.windowId, url: tab.url, previous: this.ownedTab(tab.id) };
	}
	receipt(session, snapshot) {
		if (!snapshot) return {};
		const previous = snapshot.previous?.session;
		if (!previous || previous === session) return { force: true, alreadyShared: !!previous };
		const tx = session.handoff;
		if (!tx || tx.previous !== snapshot.previous || tx.cancelled) throw new Error("The transfer was cancelled.");
		return { force: true, transferId: tx.id, transferredFrom: String(previous.options.clientName || "unknown"),
			transferredFromSessionId: previous.id };
	}
	async takeNumbered(tab, session, snapshot, active, remember) {
		const { previous } = snapshot;
		const valid = current => active() && !session.disconnected && !this.isReserved(tab.id) &&
			matchesNumberedTab(current, snapshot.id, snapshot.url) && current.windowId === snapshot.windowId &&
			current.index === tab.index && current.groupId === tab.groupId && current.pinned === tab.pinned;
		const checkOwner = () => {
			if (!valid(tab) || this.ownedTab(tab.id) !== previous || this.isMoving(tab.id) || session.handoff)
				throw new Error("The requested tab or its owner changed during approval.");
		};
		checkOwner();
		if (remember) {
			await rememberSite(snapshot.url);
			const current = await chrome.tabs.get(tab.id);
			if (!valid(current)) throw new Error("The requested tab changed during approval.");
			checkOwner();
		}
		if (!previous || previous.session === session) {
			this.claim(tab, session);
			return;
		}
		const tx = { id: crypto.randomUUID(), previous, session, tab: { ...tab } };
		session.handoff = tx;
		this._moving.set(tab.id, tx);
		tx.timer = setTimeout(() => void this.abortTransfer(session), TRANSFER_TIMEOUT_MS);
		tx.pending = (async () => {
			await previous.label;
			const current = await chrome.tabs.get(tab.id);
			if (tx.cancelled || !valid(current) || this.ownedTab(tab.id) !== previous || previous.session.disconnected)
				throw new Error("Tab ownership changed before transfer.");
			tx.released = true;
			await this.release(tab.id, tx);
			const fresh = await chrome.tabs.get(tab.id);
			if (tx.cancelled || !valid(fresh) || previous.session.disconnected || this.ownedTab(tab.id) || this._moving.get(tab.id) !== tx)
				throw new Error("Transfer cancelled or tab changed during detach.");
			// Do not move the page until Playwright actually has a matching CDP target.
			this.claim(fresh, session, { announce: true, tx });
		})();
		try {
			await tx.pending;
		} catch (error) {
			const { outcome } = await this.abortTransfer(session);
			throw new Error(error.message + (outcome ? " " + outcome : ""));
		}
	}
	_transaction(session, tabId, id) {
		const tx = this._moving.get(tabId);
		if (!tx || tx !== session.handoff || tx.id !== id || tx.cancelled || session.disconnected ||
				this.ownerOf(tabId) !== session) throw new Error("The transfer is no longer active.");
		return tx;
	}
	async verifyTransfer(session, tabId, id, number) {
		const tx = this._transaction(session, tabId, id);
		if (tx.verifying) throw new Error("Transfer already being verified.");
		tx.verifying = true;
		tx.pending = (async () => {
			const tab = await chrome.tabs.get(tabId);
			this._transaction(session, tabId, id);
			if (!matchesNumberedTab(tab, tabId, tx.tab.url) || tab.windowId !== tx.tab.windowId ||
					tab.index !== number - 1 || tab.groupId !== tx.tab.groupId || tab.pinned !== tx.tab.pinned ||
					!this.ownedTab(tabId)._attached) throw new Error("The requested tab changed before grouping.");
			const label = await this.moveTransferred(tx, tab);
			const current = await chrome.tabs.get(tabId);
			this._transaction(session, tabId, id);
			if (!matchesNumberedTab(current, tabId, tx.tab.url) || current.windowId !== tab.windowId ||
					current.groupId !== (label ? label.id : tab.groupId) || current.pinned !== tab.pinned ||
					(!label && current.index !== tab.index)) throw new Error("The transferred tab or its group changed.");
			this.ownedTab(tabId).label = label;
			tx.verified = { groupId: current.groupId, index: current.index };
			const info = pilotTabInfo(current);
			if (label) info.groupColor = label.color;
			return info;
		})();
		return await tx.pending;
	}
	async commitTransfer(session, tabId, id) {
		const tx = this._transaction(session, tabId, id);
		const current = await chrome.tabs.get(tabId);
		this._transaction(session, tabId, id);
		if (!tx.verified || !this.ownedTab(tabId)._attached || !matchesNumberedTab(current, tabId, tx.tab.url) ||
				current.windowId !== tx.tab.windowId || current.groupId !== tx.verified.groupId ||
				current.index !== tx.verified.index || current.pinned !== tx.tab.pinned)
			throw new Error("The tab changed before the transfer was committed.");
		this._finishTransfer(tx);
	}
	_finishTransfer(tx) {
		clearTimeout(tx.timer);
		this._moving.delete(tx.tab.id);
		delete tx.session.handoff;
	}
	async abortTransfer(session) {
		const tx = session.handoff;
		if (!tx) return {};
		tx.cancelled = true;
		return await (tx.recovery ??= this._recover(tx));
	}
	async _recover(tx) {
		const { tab, previous, session } = tx;
		try {
			await tx.pending.catch(() => {});
			if (!tx.released) {
				if (previous.session.disconnected && this.ownedTab(tab.id) === previous)
					await this.release(tab.id, tx);
				return {};
			}
			if (this.ownerOf(tab.id) === session) await this.release(tab.id, tx);
			if (!previous.session.disconnected && !this.ownedTab(tab.id) && !this.isReserved(tab.id)) {
				const current = await chrome.tabs.get(tab.id);
				if (matchesNumberedTab(current, tab.id, tab.url) && current.windowId === tab.windowId) {
					const label = await this.restoreGroup(tx, current);
					const fresh = await chrome.tabs.get(tab.id);
					if (matchesNumberedTab(fresh, tab.id, tab.url) && fresh.windowId === tab.windowId &&
							!previous.session.disconnected && !this.ownedTab(tab.id) && !this.isReserved(tab.id)) {
						this.claim(fresh, previous.session, { announce: true, tx });
						this.ownedTab(tab.id).label = tx.groupChanged ? label : previous.label;
						return { outcome: "Original Pilot ownership restored." };
					}
				}
			}
		} catch {
			// A closed, moved or no-longer-authorized page must never be claimed blindly.
		} finally {
			this._finishTransfer(tx);
		}
		return { outcome: "Tab released. Original Pilot ownership could not be restored." };
	}
	async reserve(tabId) {
		if (this.isMoving(tabId)) throw new Error("This Edge tab is being transferred.");
		this._reservedTabIds.add(tabId);
		await this.release(tabId);
	}
	unreserve(tabId) {
		this._reservedTabIds.delete(tabId);
	}
	isReserved(tabId) {
		return this._reservedTabIds.has(tabId);
	}
	isFree(tabId) {
		return !this.isMoving(tabId) && !this._tabs.has(tabId) && !this._reservedTabIds.has(tabId);
	}
	ownedTab(tabId) {
		return this._tabs.get(tabId);
	}
	ownerOf(tabId) {
		return this._tabs.get(tabId)?.session;
	}
	tabIdsOf(session) {
		return [...this._tabs.values()].filter((tab) => tab.session === session).map((tab) => tab.tabId);
	}
	claim(tab, session, options = { announce: true }) {
		const tabId = tab.id;
		if (this._moving.get(tabId) !== options.tx)
			throw new Error("This Edge tab is being transferred.");
		const owner = this.ownerOf(tabId);
		if (owner === session) return;
		if (owner) throw new Error("This tab is already connected to another client");
		if (this._reservedTabIds.has(tabId)) throw new Error("This tab is a connect page");
		const owned = new OwnedTab(tab, session, options.announce);
		this._tabs.set(tabId, owned);
		if (!options.tx) owned.label = this.onTabClaimed?.(tab, session);
	}
	async release(tabId, tx) {
		if (this._moving.get(tabId) !== tx) return;
		const tab = this._tabs.get(tabId);
		if (!tab) return;
		this._tabs.delete(tabId);
		tab.session.tabReleased(tabId);
		await tab.dispose();
	}
	async transfer(tab, to) {
		if (this.isMoving(tab.id)) return;
		await this.release(tab.id);
		if (this.isFree(tab.id) && !to.disconnected) this.claim(tab, to);
	}
	async releaseAll(session) {
		const pending = [this.abortTransfer(session)];
		for (const tabId of this.tabIdsOf(session)) {
			const tx = this._moving.get(tabId);
			pending.push(tx ? this.abortTransfer(tx.session) : this.release(tabId));
		}
		await Promise.all(pending);
	}
	_onTabCreated(tab) {
		const opener = tab.openerTabId === void 0 ? void 0 : this.ownerOf(tab.openerTabId);
		if (opener) this.claim(tab, opener);
	}
	_onTabRemoved(tabId, removeInfo) {
		this._reservedTabIds.delete(tabId);
		const tx = this._moving.get(tabId);
		if (tx) void this.abortTransfer(tx.session);
		const tab = this._tabs.get(tabId);
		if (!tab) return;
		this._tabs.delete(tabId);
		tab.session.tabClosed(tabId, removeInfo);
		tab.dispose();
	}
};
//#endregion
//#region src/background.ts
/**
* Copyright (c) Microsoft Corporation.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
* http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
var Extension = class {
	_broker;
	_picker;
	_ready;
	constructor() {
		const listeners = new ChromeListeners();
		const registry = new TabRegistry(listeners);
		const groups = new TabGroupManager(registry, listeners);
		this._ready = Promise.all([registry.ready, groups.ready]);
		this._picker = new TabPicker(registry, groups);
		this._broker = new ConnectionBroker(registry, groups, this._picker, listeners);
		chrome.runtime.onMessage.addListener(this._onMessage.bind(this));
		chrome.action.onClicked.addListener(() => void this._showManagePage());
	}
	async _showManagePage() {
		const url = chrome.runtime.getURL("manage.html");
		const [tab] = await chrome.tabs.query({ url });
		if (!tab) {
			await chrome.tabs.create({ url });
			return;
		}
		await chrome.tabs.update(tab.id, { active: true });
		await chrome.windows.update(tab.windowId, { focused: true });
	}
	_onMessage(message, sender, sendResponse) {
		this._handleMessage(message, sender).then((result) => sendResponse({
			success: true,
			...result
		}), (error) => sendResponse({
			success: false,
			error: error.message
		}));
		return true;
	}
	async _handleMessage(message, sender) {
		await this._ready;
		const senderTabId = sender.tab?.id;
		switch (message.type) {
			case "connectionRequested": return await this._broker.request(senderTabId, message.mcpRelayUrl, message.tabNumber, message.targetUrl, message.openUrl, message.force);
			case "getCandidates": return await this._picker.candidates();
			case "getAppendApproval": return await this._broker.appendApproval(sender, message.nonce);
			case "allowAppend": return await this._broker.appendApproval(sender, message.nonce, message.tabIds ?? [], message.automatic, message.remember, message.force);
			case "connect": return await this._broker.connect(senderTabId, message.options, message.selection);
			case "getStatus": return { sessions: this._broker.status() };
			case "disconnect": return this._broker.disconnect(message.sessionId);
			case "keepalive": return;
		}
	}
};
new Extension();
//#endregion

chrome.runtime.onInstalled.addListener(details => {
	backupOnUpdate(details).catch(() => console.warn("Pilot 未能创建初始备份，请在授权设置中查看备份状态。"));
});
