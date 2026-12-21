// Adapted from Microsoft Playwright's browserModel.ts, Copyright (c) Microsoft Corporation.
// Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE.
"use strict";

// Playwright owns the WebSocket, timeout and CDP connection. Pilot's extension
// speaks chrome.* RPC over that socket, so keep its approvals, tab IDs and CDP
// session mapping private to this connection.
class PilotTransport {
  constructor(wire, background, logError) {
    this._wire = wire;
    this._background = background;
    this._logError = logError;
    this.attachEvents = new (require("node:events").EventEmitter)();
    this.attachErrors = new Map();
    this._knownTabIds = new Set();
    this._tabSessions = new Map();
    this._autoAttach = false;
    this._nextSessionId = 1;
    this._requests = new Map();
    this._nextRequestId = 1;
    this.ready = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._rejectReady = reject;
    });
    wire.onmessage = message => this._receive(message);
    wire.onclose = reason => {
      this._closed = new Error(reason || "The Edge Pilot connection closed.");
      this._rejectReady(this._closed);
      for (const { reject } of this._requests.values()) reject(this._closed);
      this._requests.clear();
      this.onclose?.(this._closed.message);
    };
  }

  close() { this._wire.close(); }
  closeAndWait() { return this._wire.closeAndWait(); }

  // Commands from Playwright and requests to the extension use distinct IDs.
  async send({ id, method, params, sessionId }) {
    let response;
    try {
      const result = await this.handleCDPCommand(method, params, sessionId);
      response = { id, sessionId, result };
    } catch (error) {
      response = { id, sessionId, error: { message: error.message } };
    }
    if (!this._closed) this.onmessage?.(response);
    else this.onclose?.(this._closed.message);
  }

  request(method, params) {
    if (this._closed) return Promise.reject(this._closed);
    const id = this._nextRequestId++;
    return new Promise((resolve, reject) => {
      this._requests.set(id, { resolve, reject });
      try {
        this._wire.send({ id, method, params });
      } catch (error) {
        this._requests.delete(id);
        reject(error);
      }
    });
  }

  _receive(message) {
    if (this._closed) return;
    if (!message.id) return this._onExtensionEvent(message);
    const callbacks = this._requests.get(message.id);
    if (!callbacks) return;
    this._requests.delete(message.id);
    if (message.error) callbacks.reject(new Error(message.error));
    else callbacks.resolve(message.result);
  }

  async handleCDPCommand(method, params, sessionId) {
    switch (method) {
      case "Browser.getVersion":
        return {
          protocolVersion: "1.3",
          product: "Chrome/Extension-Bridge",
          userAgent: "CDP-Bridge-Server/1.0.0"
        };
      case "Browser.setDownloadBehavior":
        return {};
      case "Target.setAutoAttach":
        if (sessionId)
          break;
        await this._enableAutoAttach();
        return {};
      case "Target.createTarget":
      case "Target.closeTarget":
        throw new Error("Edge Pilot requires explicit approval for tab changes. Use browser_open_tab to open a tab.");
      case "Target.getTargetInfo":
        return sessionId ? this._findTabSession((s) => s.sessionId === sessionId)?.targetInfo : void 0;
      case "Page.bringToFront":
      case "Target.activateTarget":
        if (this._background)
          return {};
        break;
    }
    return await this.request("chrome.debugger.sendCommand", [this._debuggerTarget(method, sessionId), method, params]);
  }
  // Turn auto-attach on and attach to every tab we already know about.
  async _enableAutoAttach() {
    this._autoAttach = true;
    const tabIds = [...this._knownTabIds];
    await Promise.all(tabIds.map((tabId) => this._attachTab(tabId).catch(this._logError)));
  }
  // Resolves the chrome.debugger target for a CDP command from Playwright:
  // 1. No sessionId: browser-level command (Storage.*, Browser.*, ...). chrome.debugger.sendCommand
  //    requires a target, so route through any attached tab; the result does not depend on the tab.
  // 2. sessionId is a relay-level tab session (pw-tab-N) → strip it and route by tabId.
  // 3. sessionId is a child CDP session (worker, oopif) → route to its owning tab,
  //    keep the sessionId so the extension forwards it to chrome.debugger.
  _debuggerTarget(method, sessionId) {
    if (!sessionId) {
      const firstSession = this._tabSessions.values().next().value;
      if (!firstSession)
        throw new Error(`No attached tab to forward browser-level command: ${method}`);
      return { tabId: firstSession.tabId };
    }
    const tabSession = this._findTabSession((s) => s.sessionId === sessionId);
    if (tabSession)
      return { tabId: tabSession.tabId };
    const parentSession = this._findTabSession((s) => s.childSessions.has(sessionId));
    if (parentSession)
      return { tabId: parentSession.tabId, sessionId };
    throw new Error(`No tab found for sessionId: ${sessionId}`);
  }
  _onExtensionEvent(event) {
    switch (event.method) {
      case "chrome.tabs.onCreated": {
        const [tab] = event.params;
        if (tab.id === void 0)
          break;
        this.attachErrors.delete(tab.id);
        this._knownTabIds.add(tab.id);
        if (this._autoAttach)
          void this._attachTab(tab.id).catch(this._logError);
        break;
      }
      case "chrome.tabs.onRemoved": {
        const [tabId] = event.params;
        this._knownTabIds.delete(tabId);
        this._detachTab(tabId);
        break;
      }
      case "chrome.debugger.onEvent": {
        const [source, method, params] = event.params;
        this._onDebuggerEvent(source, method, params);
        break;
      }
      case "chrome.debugger.onDetach": {
        const [source] = event.params;
        if (source.tabId !== void 0) {
          this._knownTabIds.delete(source.tabId);
          this._detachTab(source.tabId);
        }
        break;
      }
      case "extension.initialized":
        this.pilotInitialTab = event.params?.[0];
        this.canTransfer = event.params?.[1]?.singleTabTransfer === true;
        this._resolveReady();
        break;
    }
  }
  _onDebuggerEvent(source, method, params) {
    if (source.tabId === void 0)
      return;
    const tabSession = this._tabSessions.get(source.tabId);
    if (!tabSession)
      return;
    const childSessionId = params?.sessionId;
    if (method === "Target.attachedToTarget" && childSessionId)
      tabSession.childSessions.add(childSessionId);
    else if (method === "Target.detachedFromTarget" && childSessionId)
      tabSession.childSessions.delete(childSessionId);
    const sessionId = source.sessionId || tabSession.sessionId;
    this.onmessage?.({ sessionId, method, params });
  }
  async _attachTab(tabId) {
    const existing = this._tabSessions.get(tabId);
    if (existing)
      return existing;
    let result;
    try {
      await this.request("chrome.debugger.attach", [{ tabId }, "1.3"]);
      result = await this.request("chrome.debugger.sendCommand", [{ tabId }, "Target.getTargetInfo"]);
      if (!this._knownTabIds.has(tabId)) return;
    } catch (error) {
      if (this._knownTabIds.has(tabId)) {
        this.attachErrors.set(tabId, error);
        this.attachEvents.emit("failed", tabId, error);
      }
      throw error;
    }
    const targetInfo = result?.targetInfo;
    const sessionId = `pw-tab-${this._nextSessionId++}`;
    const tabSession = { tabId, sessionId, targetInfo, childSessions: new Set() };
    this._tabSessions.set(tabId, tabSession);
    this.onmessage?.({
      method: "Target.attachedToTarget",
      params: {
        sessionId,
        targetInfo: { ...targetInfo, attached: true },
        waitingForDebugger: false
      }
    });
    return tabSession;
  }
  _detachTab(tabId) {
    this.attachErrors.delete(tabId);
    const tabSession = this._tabSessions.get(tabId);
    if (!tabSession)
      return;
    this._tabSessions.delete(tabId);
    this.onmessage?.({
      method: "Target.detachedFromTarget",
      params: {
        sessionId: tabSession.sessionId,
        targetId: tabSession.targetInfo?.targetId
      }
    });
  }
  _findTabSession(predicate) {
    for (const session of this._tabSessions.values()) {
      if (predicate(session))
        return session;
    }
    return void 0;
  }
}

module.exports = PilotTransport;
