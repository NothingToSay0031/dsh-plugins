window.__ModuleLoader__.load({
  id: '@local/dsh-branch-here',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'local.branch-here';
    const POINTS = 'localBranchHereRewindPoints';
    const SEQUENCE = 'fork-from-seq';
    const sequenceToken = `/${SEQUENCE}`;
    const en = {
      action: 'Branch here',
      sequenceAction: 'Branch at sequence',
      sequenceDescription: 'Open a branch through the specified event, including that event.',
      sequenceHint: 'Event sequence number, e.g. 205847',
      sequenceInvalid: 'Enter a non-negative integer sequence number.',
      sequenceRange: 'Choose an event from 0 to {latest}.',
      sequenceDraft: 'Use an empty composer without attachments for this command.',
      description: 'Create and open a branch from the latest committed event. Also available as /fork-here.',
      noEvent: 'This session has no committed event to branch from.',
      forkDenied: 'You do not have permission to branch this conversation.',
      branchBusy: 'Another branch or retraction is in progress.',
      forkFailed: 'Could not create the session branch: {reason}',
      createdButFollowupFailed: 'The branch was created, but a follow-up step failed: {reason}',
      createdCouldNotOpen: 'The branch was created, but could not be opened. Open session {sessionId} from the sidebar. {reason}',
      unknownFailure: 'Unknown error',
      copy: 'Copy', copied: 'Copied', copyFailed: 'Could not copy text',
      retract: 'Retract', hint: 'Archive this conversation and edit the message in a new branch.',
      question: 'Retract this message?',
      explanation: 'This conversation will be archived first. A new conversation will open just before this message, with its text ready to edit. Nothing will be sent.',
      effects: 'Archiving requests a stop for running work, including subagents, background jobs and reminders. File changes remain in effect.',
      hasDraft: 'Your current draft stays with the archived conversation.',
      attachments: 'Reattach images and files before sending.',
      cancel: 'Cancel', confirm: 'Confirm', close: 'Close',
      archiving: 'Archiving the original conversation…',
      branching: 'Creating the branch and preparing your draft…',
      restoring: 'Restoring the original conversation…',
      empty: 'This message has no text to restore.',
      unavailable: 'This message cannot be isolated from other queued input. The original conversation is unchanged.',
      history: 'Could not read the message or its branch point. Reopen the conversation and try again.',
      sending: 'Wait for the pending message to finish sending and try again.',
      queued: 'Finish or remove queued messages before retracting.',
      unsaved: 'Save or remove unsent attachments before retracting.',
      access: 'You need permission to archive, restore and branch this conversation.',
      createAccess: 'Retracting the first message requires permission to create a new conversation here.',
      changed: 'The original conversation changed. Please try again.',
      failed: 'Could not retract the message',
      archiveFailed: 'Could not confirm the archive. No new conversation was requested. Check the original in the sidebar.',
      restored: 'The original conversation is back in the sidebar. Stopped tasks may need to be restarted.',
      restoreFailed: 'Could not restore the original automatically. Restore it from Archived.',
      incomplete: 'A branch was created but could not be opened with your draft. Check the sidebar before trying again.',
      partial: 'Draft ready. The branch title or workspace could not be updated.',
      unattached: 'Draft ready. The new conversation could not be added to the original workspace.',
    };
    const zh = {
      action: '从此处分支',
      sequenceAction: '从指定序号分支',
      sequenceDescription: '从指定事件创建并打开分支，包含该事件。',
      sequenceHint: '输入事件序号，例如 205847',
      sequenceInvalid: '请输入非负整数作为事件序号。',
      sequenceRange: '请输入 0 到 {latest} 之间的事件序号。',
      sequenceDraft: '请先清空草稿和附件，再选择此命令。',
      description: '从最新已提交事件创建并打开分支会话。也可输入 /fork-here。',
      noEvent: '当前会话没有可分支的已提交事件。',
      forkDenied: '没有权限为此会话创建分支。',
      branchBusy: '正在创建分支或撤回消息，请稍后重试。',
      forkFailed: '创建分支会话失败：{reason}',
      createdButFollowupFailed: '分支已创建，但后续步骤失败：{reason}',
      createdCouldNotOpen: '分支已创建，但未能打开。可从侧栏打开会话 {sessionId}。{reason}',
      unknownFailure: '未知错误',
      copy: '复制', copied: '已复制', copyFailed: '复制失败',
      retract: '撤回', hint: '归档当前会话，在新分支中编辑这条消息。',
      question: '撤回这条消息？',
      explanation: '先归档当前会话，再从发送这条消息前的位置新建会话。原文会放回输入框，不会自动发送。',
      effects: '归档会请求停止当前任务、子代理、后台命令和相关提醒。已修改的文件不会还原。',
      hasDraft: '当前草稿会留在已归档的原会话中。',
      attachments: '发送前请重新添加图片和文件。',
      cancel: '取消', confirm: '确定', close: '关闭',
      archiving: '正在归档原会话…',
      branching: '正在新建会话并恢复草稿…',
      restoring: '正在恢复原会话…',
      empty: '这条消息没有可恢复的文字。',
      unavailable: '无法将这条消息与其他排队输入安全分开，原会话已保留。',
      history: '暂时无法读取消息或分支位置，请重新打开会话后再试。',
      sending: '有消息正在发送，请等发送完成后再试。',
      queued: '请先处理排队中的消息，再尝试撤回。',
      unsaved: '请先保存或移除草稿中的附件，再尝试撤回。',
      access: '撤回需要归档、恢复和创建分支的权限。',
      createAccess: '撤回首条消息需要在这里新建会话的权限。',
      changed: '原会话状态已变化，请重试。',
      failed: '未能撤回消息',
      archiveFailed: '未能确认归档成功，未请求新建会话。请在侧栏检查原会话。',
      restored: '原会话已恢复到侧栏。已停止的任务可能需要重新启动。',
      restoreFailed: '未能自动恢复原会话，请从「已归档」中恢复。',
      incomplete: '分支已创建，但未能打开并恢复草稿。重试前请先检查侧栏。',
      partial: '草稿已恢复。分支标题或工作区未能更新。',
      unattached: '草稿已恢复。新会话未能加入原工作区。',
    };

    const style = `
      .branch-here-retract, .branch-here-close {
        display:inline-flex; align-items:center; justify-content:center; flex:none; box-sizing:border-box;
        width:calc(28px + var(--dsh-content-font-delta, 0px)); height:calc(28px + var(--dsh-content-font-delta, 0px));
        padding:6px; border:none; border-radius:var(--dsw-radius-sm); background:transparent;
        color:var(--dsw-alias-label-tertiary); cursor:pointer;
      }
      .branch-here-retract svg {
        width:calc(15px + var(--dsh-content-font-delta, 0px)); height:calc(15px + var(--dsh-content-font-delta, 0px));
      }
      .branch-here-retract:focus-visible, .branch-here-dialog button:focus-visible {
        outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px;
      }
      .branch-here-steering-row { display:flex; flex-direction:column; align-items:flex-end; min-width:0; }
      .branch-here-steering-actions {
        display:flex; align-items:center; gap:4px; min-height:28px; color:var(--dsw-alias-label-tertiary);
        opacity:0; transition:opacity 120ms ease;
      }
      .branch-here-steering-row:hover .branch-here-steering-actions,
      .branch-here-steering-row:focus-within .branch-here-steering-actions { opacity:1; }
      @media (hover:none) { .branch-here-steering-actions { opacity:1; } }
      .branch-here-steering-action {
        display:inline-flex; align-items:center; justify-content:center; flex:none; box-sizing:border-box;
        width:28px; height:28px; padding:6px; border:none; border-radius:var(--dsw-radius-sm);
        color:var(--dsw-alias-label-tertiary); background:transparent; cursor:pointer;
      }
      .branch-here-steering-action:hover { color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-interactive-bg-hover); }
      .branch-here-steering-action:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
      .branch-here-steering-action svg { width:15px; height:15px; }
      .branch-here-steering-time { margin-right:2px; font-size:12px; line-height:20px; color:var(--dsw-alias-label-tertiary); }
      .branch-here-tip {
        display:inline-flex; align-items:safe center; position:fixed; z-index:100; width:max-content;
        box-sizing:border-box; max-width:min(50vw, calc(100vw - 24px)); max-height:calc(100vh - 24px);
        overflow:auto; padding:3px 7px; border-radius:var(--dsw-radius-sm);
        background:var(--dsw-alias-tooltip-bg); color:var(--dsw-alias-tooltip-label);
        font-size:13px; line-height:20px; white-space:pre-line; overflow-wrap:break-word; pointer-events:none;
      }
      .branch-here-tip[data-material] {
        color:var(--dsw-alias-label-primary); box-shadow:var(--dsw-shadow-lv2);
        backdrop-filter:var(--dsw-menu-backdrop-filter);
      }
      .branch-here-layer {
        pointer-events:auto; position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center;
        padding:max(24px, var(--dsh-frame-overlay-top, 24px)) 24px; -webkit-app-region:no-drag;
      }
      .branch-here-mask {
        position:absolute; inset:var(--dsh-frame-chrome-top, 0px) 0 0;
        backdrop-filter:var(--dsw-mask-blur); background:var(--dsw-alias-bg-mask-1);
      }
      .branch-here-dialog {
        box-sizing:border-box; position:relative; display:flex; flex-direction:column; gap:20px;
        width:min(380px, 100%); max-height:100%; padding:0 0 24px; overflow:auto; overscroll-behavior:contain;
        border-radius:var(--dsw-radius-panel); background:var(--dsw-alias-bg-layer-2); box-shadow:var(--dsw-elevation-prominent);
        color:var(--dsw-alias-label-primary); outline:none;
      }
      .branch-here-head, .branch-here-foot { display:flex; align-items:center; gap:8px; padding:0 24px; }
      .branch-here-head { justify-content:space-between; padding-block:22px 12px; }
      .branch-here-head h2 { margin:0; font-size:16px; line-height:24px; font-weight:500; }
      .branch-here-close { width:28px; height:28px; padding:0; color:var(--dsw-alias-label-secondary); }
      .branch-here-body { font-size:14px; line-height:22px; padding:0 24px; overflow-wrap:anywhere; }
      .branch-here-body p { margin:0; }
      .branch-here-body p + p { margin-top:8px; color:var(--dsw-alias-label-secondary); }
      .branch-here-foot { justify-content:flex-end; flex-wrap:wrap; }
      .branch-here-foot button {
        display:inline-flex; align-items:center; justify-content:center; min-height:36px; padding:0 14px;
        border:none; border-radius:var(--dsw-radius-md); font:inherit; font-size:14px; line-height:22px; cursor:pointer;
        color:var(--dsw-alias-label-primary); background:transparent;
        box-shadow:inset 0 0 0 var(--dsh-hairline-width, .5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3));
      }
      .branch-here-foot .branch-here-confirm {
        box-shadow:none; background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground);
      }
      @media (hover:hover) {
        .branch-here-retract:hover, .branch-here-close:hover, .branch-here-foot button:hover {
          color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-interactive-bg-hover);
        }
        .branch-here-foot .branch-here-confirm:hover {
          background:var(--dsw-alias-button-primary-hover); color:var(--dsw-alias-label-primary-foreground);
        }
      }
      .branch-here-progress { margin-top:10px; height:3px; overflow:hidden; border-radius:2px; background:var(--dsw-alias-border-l1); }
      .branch-here-progress::before { content:''; display:block; height:100%; width:40%; background:var(--dsw-alias-brand-primary); }
      @media (prefers-reduced-motion:no-preference) {
        .branch-here-tip, .branch-here-dialog, .branch-here-mask { animation:branch-here-in 150ms var(--ds-ease-in-out); }
        .branch-here-progress::before { animation:branch-here-progress 1.1s ease-in-out infinite alternate; }
      }
      @keyframes branch-here-in { from { opacity:0 } }
      @keyframes branch-here-progress { to { transform:translateX(150%) } }
    `;

    function Tooltip({ anchor, label, useTheme }) {
      const bubble = React.useRef(null);
      const material = useTheme(s => '--dsw-material-selection' in s.active.tokens);
      React.useLayoutEffect(() => {
        const node = bubble.current;
        const button = anchor.current;
        const view = node.ownerDocument.defaultView;
        const fit = () => {
          const rect = button.getBoundingClientRect();
          const { width, height } = node.getBoundingClientRect();
          const left = Math.min(rect.left + (rect.width - width) / 2, view.innerWidth - 12 - width);
          const below = rect.bottom + 8;
          const top = below + height <= view.innerHeight - 12 ? below : rect.top - 8 - height;
          node.style.left = `${Math.max(12, left)}px`;
          node.style.top = `${Math.max(12, top)}px`;
        };
        fit();
        view.addEventListener('resize', fit);
        view.addEventListener('scroll', fit, true);
        return () => {
          view.removeEventListener('resize', fit);
          view.removeEventListener('scroll', fit, true);
        };
      }, [anchor, label]);
      return h('span', { ref: bubble, role: 'tooltip', className: 'branch-here-tip', 'data-material': material || undefined }, label);
    }

    function RetractButton({ sessionId, messageId, useSessions, useAccess, useTheme, requestRewind, t }) {
      const canFork = useAccess('session/fork');
      const canArchive = useAccess('workspace/archiveSession');
      const canRestore = useAccess('workspace/unarchiveSession');
      const origin = useSessions(s => s.byId[sessionId]?.origin);
      const anchor = React.useRef(null);
      const [show, setShow] = React.useState(false);
      if (!canFork || !canArchive || !canRestore || origin === 'subagent' || origin === 'side') return null;
      const label = t('retract');
      return h(React.Fragment, null, h('button', {
        ref: anchor, type: 'button', className: 'branch-here-retract',
        'aria-label': label, 'aria-description': t('hint'), 'aria-haspopup': 'dialog',
        onPointerEnter: e => { if (e.pointerType !== 'touch') setShow(true); },
        onPointerLeave: () => setShow(false), onBlur: () => setShow(false),
        onFocus: e => { if (e.currentTarget.matches(':focus-visible')) setShow(true); },
        onKeyDown: e => { if (e.key === 'Escape') setShow(false); },
        onClick: () => { setShow(false); void requestRewind(messageId); },
      }, h('svg', {
        viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M9 4 3.5 9.5 9 15M4 9.5h11a5.25 5.25 0 0 1 0 10.5H7' }))),
      show && h(Tooltip, { anchor, label, useTheme }));
    }

    function steeringContent(content) {
      const text = [];
      const attachments = [];
      const extraBlocks = [];
      for (const block of content ?? []) {
        if (block?.type === 'text' && typeof block.text === 'string') text.push(block.text);
        else if (block?.type === 'image' && block.attachment !== undefined) {
          attachments.push({ type: 'image', image: { attachment: block.attachment } });
        } else if (block?.type === 'file' && block.attachment !== undefined) {
          attachments.push({ type: 'file', file: block.attachment });
        } else if (block !== undefined) extraBlocks.push(block);
      }
      return { text: text.join(''), attachments, extraBlocks };
    }

    function SteeringCopyButton({ text, useTheme, t }) {
      const anchor = React.useRef(null);
      const [feedback, setFeedback] = React.useState(null);
      const [show, setShow] = React.useState(false);
      React.useEffect(() => {
        if (!feedback) return;
        const timer = setTimeout(() => setFeedback(null), 1600);
        return () => clearTimeout(timer);
      }, [feedback]);
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(text);
          setFeedback('copied');
        } catch { setFeedback('copyFailed'); }
      };
      const label = t(feedback ?? 'copy');
      return h(React.Fragment, null, h('button', {
        ref: anchor, type: 'button', className: 'branch-here-steering-action', 'aria-label': label,
        onPointerEnter: e => { if (e.pointerType !== 'touch') setShow(true); },
        onPointerLeave: () => setShow(false), onBlur: () => setShow(false),
        onFocus: e => { if (e.currentTarget.matches(':focus-visible')) setShow(true); },
        onClick: () => { void copy(); },
      }, h('svg', {
        viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, feedback === 'copied' ? h('path', { d: 'm5 12 4 4L19 6' }) : h(React.Fragment, null,
        h('rect', { x: 8, y: 8, width: 11, height: 11, rx: 2 }),
        h('path', { d: 'M5 16V6a2 2 0 0 1 2-2h10' }),
      ))), (show || feedback) && h(Tooltip, { anchor, label, useTheme }));
    }

    function SteeringMessageView({ node, renderFactorySlot, loadImage, sessionId, useSessions, useAccess,
      useTheme, requestRewind, t }) {
      const data = node.data ?? {};
      const messageId = data.messageId;
      const content = steeringContent(data.content);
      const canRetract = messageId !== undefined;
      const time = Number.isFinite(data.time)
        ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(data.time))
        : null;
      return h('div', {
        className: 'branch-here-steering-row',
        'data-chat-steering-batch': data.batchStart === true ? 'start' : undefined,
      },
        renderFactorySlot('conversation.chat.user.content', {
          content: {
            ...content,
            ...(Array.isArray(data.referenceLabels) ? { referenceLabels: data.referenceLabels } : {}),
          },
          loadImage,
          facts: {
            ...(Array.isArray(data.referenceLabels) ? { sessionLabels: data.referenceLabels } : {}),
            ...(Array.isArray(data.skillNames) ? { skillNames: data.skillNames } : {}),
          },
          interactive: true,
        }),
        h('div', { className: 'branch-here-steering-actions' },
          time && h('span', { className: 'branch-here-steering-time' }, time),
          content.text && h(SteeringCopyButton, { text: content.text, useTheme, t }),
          canRetract && h(RetractButton, {
            sessionId, messageId, useSessions, useAccess, useTheme, requestRewind, t,
          }),
        ),
      );
    }

    function Dialog({ state, onClose, onConfirm, Portal, t }) {
      const panel = React.useRef(null);
      const initial = React.useRef(null);
      const titleId = React.useId();
      const bodyId = React.useId();
      const asking = state.stage === 'question';
      const failed = state.stage === 'failed';
      const busy = !asking && !failed;
      const close = () => { if (!busy) onClose(state); };
      React.useLayoutEffect(() => {
        const node = panel.current;
        const doc = node.ownerDocument;
        const previous = doc.activeElement;
        return () => {
          if (previous?.isConnected && (node.contains(doc.activeElement) || doc.activeElement === doc.body)) {
            previous.focus({ preventScroll: true });
          }
        };
      }, []);
      React.useLayoutEffect(() => {
        (initial.current ?? panel.current).focus({ preventScroll: true });
      }, [state.stage]);
      function keyDown(event) {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        const node = panel.current;
        if (!node || event.target?.closest?.('[role="dialog"]') && !node.contains(event.target)) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) close();
        } else if (event.key === 'Tab') {
          const buttons = node.querySelectorAll('button:not(:disabled)');
          const first = buttons[0] ?? node;
          const last = buttons[buttons.length - 1] ?? node;
          const current = node.ownerDocument.activeElement;
          if (!node.contains(current) || current === node || current === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          }
        }
      }
      return h(Portal, { onKeyDownCapture: keyDown },
        h('div', { className: 'branch-here-layer', role: 'presentation' },
          h('div', { className: 'branch-here-mask', 'aria-hidden': true, onClick: close }),
          h('div', { className: 'branch-here-dialog', ref: panel, tabIndex: -1,
            role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, 'aria-describedby': bodyId },
          h('div', null,
            h('div', { className: 'branch-here-head' },
              h('h2', { id: titleId }, t(failed ? 'failed' : asking ? 'question' : 'retract')),
              !busy && h('button', { type: 'button', className: 'branch-here-close', 'aria-label': t('close'), onClick: close },
                h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
                  h('path', { d: 'M3 3l10 10M13 3 3 13', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' })))),
            h('div', { className: 'branch-here-body', id: bodyId },
              asking && h(React.Fragment, null,
                h('p', null, t('explanation')), h('p', null, t('effects')),
                state.hasDraft && h('p', null, t('hasDraft')),
                state.attachments && h('p', null, t('attachments'))),
              failed && h('div', { role: 'alert' }, state.messages.map(key => h('p', { key }, t(key)))),
              busy && h('div', { role: 'status' }, t(state.stage),
                h('div', { className: 'branch-here-progress', role: 'progressbar', 'aria-label': t(state.stage) })))),
          !busy && h('div', { className: 'branch-here-foot' },
            h('button', { type: 'button', ref: initial, onClick: close }, t(asking ? 'cancel' : 'close')),
            asking && h('button', { type: 'button', className: 'branch-here-confirm', onClick: () => { void onConfirm(state); } }, t('confirm'))))));
    }

    function Overlay({ useRewindDialog, useDocumentPortal, onClose, onConfirm, t }) {
      const state = useRewindDialog(s => s);
      const Portal = useDocumentPortal();
      return h(React.Fragment, null, h('style', null, style),
        state && h(Dialog, { state, onClose, onConfirm, Portal, t }));
    }

    function Composer({ sessionId, focusDraft }) {
      React.useEffect(() => { focusDraft(); }, [sessionId, focusDraft]);
      return null;
    }

    function dialogStore() {
      let value = null;
      const listeners = new Set();
      return {
        getSnapshot: () => value,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        set(next) { value = next; for (const fn of listeners) fn(); },
      };
    }

    function messageAt(binding, id) {
      return binding.eventSource.getSnapshot().entries.findLast(({ type, event }) =>
        type === 'event' && event.type === 'user/message' && event.surfaceOp === 'append'
        && event.data.id === id && event.data.source.kind === 'user')?.event;
    }

    async function cutFor(ctx, binding, seq, signal) {
      const point = binding.session.projections.faceOf(POINTS).getSnapshot()?.find(([at]) => at === seq);
      if (point && point[1] !== null) return point[1];
      // An open tab can still have a pre-reload projection that marked all
      // follow-ups unsafe. Recheck only missing or refused cuts with the Host.
      const result = await ctx.remote.session.projections({ sessionId: binding.sessionId }, signal);
      if (result.ok && result.value?.kind === 'sequenced') {
        const current = result.value.values[POINTS]?.find(([at]) => at === seq);
        if (current) return current[1];
      }
      return point?.[1];
    }

    function freshOptions(ctx, binding) {
      const row = ctx.sessions.list.getSnapshot().byId[binding.sessionId];
      const workspace = ctx.workspaces.list.getSnapshot().items.find(w => w.sessionIds.includes(binding.sessionId));
      if (!workspace && !row?.cwd) throw new Error('Missing source workspace');
      const preset = binding.session.projections.faceOf('agentPreset').getSnapshot() ?? row?.projectionValues?.agentPreset;
      return {
        ...(workspace ? { workspaceId: workspace.workspaceId } : { cwd: row.cwd }),
        ...(typeof preset === 'string' ? { agentPreset: preset } : {}),
      };
    }

    function preflight(ctx, source, input, fresh, canCreateGlobally) {
      const id = source.sessionId;
      const row = ctx.sessions.list.getSnapshot().byId[id];
      const session = source.session.getSnapshot();
      if (!row || row.origin === 'subagent' || row.origin === 'side' || session.removed || session.subagent
        || ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(id)) return 'changed';
      for (const action of ['session/fork', 'workspace/archiveSession', 'workspace/unarchiveSession']) {
        if (!ctx.remoteAccess.source('session', id, action).getSnapshot()) return 'access';
      }
      if (fresh) {
        const workspaceId = ctx.workspaces.list.getSnapshot().items.find(w => w.sessionIds.includes(id))?.workspaceId;
        if (fresh.workspaceId !== workspaceId || (!workspaceId && fresh.cwd !== row.cwd)) return 'changed';
        const allowed = workspaceId ? ctx.remoteAccess.source('workspace', workspaceId, 'session/create').getSnapshot()
          : canCreateGlobally;
        if (!allowed) return 'createAccess';
      }
      if (session.pendingSubmissions.length || ['adjudicating', 'submitting', 'sending'].includes(input.phase)) return 'sending';
      if (input.queue.length) return 'queued';
      if (input.attachmentIds.length) return 'unsaved';
    }

    function BranchIcon({ size = 16 } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false',
      },
      h('circle', { cx: 6, cy: 4, r: 2 }),
      h('circle', { cx: 6, cy: 20, r: 2 }),
      h('path', { d: 'M6 6v12M8 6h4a6 6 0 0 1 6 6v1' }),
      h('path', { d: 'm15 11 3 3 3-3' }));
    }

    function errorReason(error, t) {
      if (error && typeof error === 'object' && typeof error.rpcError?.message === 'string') {
        return error.rpcError.message;
      }
      if (error instanceof Error && error.message !== '') return error.message;
      if (typeof error === 'string' && error !== '') return error;
      return t('unknownFailure');
    }

    function latestCommittedSeq(binding) {
      let latest = -1;
      for (const entry of binding.eventSource.getSnapshot().entries) {
        if (entry.type !== 'event') continue;
        const seq = entry.event.seq;
        if (Number.isSafeInteger(seq) && seq >= 0 && seq > latest) latest = seq;
      }
      return latest;
    }

    function report(ctx, sessionId, level, text) {
      const binding = ctx.sessions.binding(sessionId);
      if (binding === undefined) return;
      try {
        ctx.conversation.input.for(binding.ctx).notify(level, text);
      } catch (error) {
        ctx.logger.warn('branch-here: could not show the Session notice');
        ctx.logger.warn(error);
      }
    }

    return {
      inject: ['commandUi', 'inputTriggers', 'sessions', 'uiWorkspace', 'conversation', 'remoteAccess', 'locale',
        'slots', 'theme', 'workspaces', 'layout', 'remote', 'remote.session'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        const pending = new Set();
        const dialog = dialogStore();
        const lifetime = new AbortController();
        const toFocus = new WeakSet();
        let request;
        // A cwd-only create names no workspace. Its grant is independent of workspace grants.
        let canCreateGlobally = false;
        ctx.remoteAccess.whenAccess('session/create', () => {
          canCreateGlobally = true;
          return () => { canCreateGlobally = false; };
        });

        // This request and its dialog belong to the plugin, not the message row.
        // Archiving releases the main view and may dispose the source binding.
        function clearRequest() {
          if (request) {
            pending.delete(request.sessionId);
            request.signal.removeEventListener('abort', dismissQuestion);
            request = undefined;
          }
          dialog.set(null);
        }

        function dismissQuestion() {
          if (dialog.getSnapshot()?.stage === 'question') clearRequest();
        }

        function closeDialog(view) {
          if (view && dialog.getSnapshot() === view && ['question', 'failed'].includes(view.stage)) clearRequest();
        }

        async function requestRewind(sessionId, messageId) {
          if (pending.has(sessionId) || request || dialog.getSnapshot() || lifetime.signal.aborted) return;
          const source = ctx.sessions.binding(sessionId);
          if (!source) return;
          const signal = AbortSignal.any([lifetime.signal, ctx.layout.beginNavigation()]);
          pending.add(sessionId);
          try {
            const message = messageAt(source, messageId);
            if (!message) return report(ctx, sessionId, 'error', t('history'));
            const content = message.data.content;
            const prompt = content.filter(b => b.type === 'text').map(b => b.text).join('');
            if (!prompt.trim()) return report(ctx, sessionId, 'info', t('empty'));
            const atSeq = await cutFor(ctx, source, message.seq, signal);
            if (signal.aborted || ctx.sessions.binding(sessionId) !== source) return;
            if (atSeq === null) return report(ctx, sessionId, 'info', t('unavailable'));
            if (!Number.isSafeInteger(atSeq) || atSeq < -1 || atSeq >= message.seq) {
              return report(ctx, sessionId, 'error', t('history'));
            }
            const input = ctx.conversation.input.for(source.ctx).state.getSnapshot();
            const fresh = atSeq === -1 ? freshOptions(ctx, source) : undefined;
            const reason = preflight(ctx, source, input, fresh, canCreateGlobally);
            if (reason) return report(ctx, sessionId, 'info', t(reason));
            request = { sessionId, source, signal, atSeq, fresh, prompt, draftRev: input.draftRev };
            signal.addEventListener('abort', dismissQuestion, { once: true });
            dialog.set({ stage: 'question', hasDraft: input.draft !== '', attachments: content.some(b => b.type !== 'text') });
          } catch (error) {
            if (!signal.aborted) report(ctx, sessionId, 'error', t('history'));
          } finally {
            if (request?.sessionId !== sessionId) pending.delete(sessionId);
          }
        }

        async function confirmRewind(view) {
          if (!request || view !== dialog.getSnapshot() || view?.stage !== 'question') return;
          const { sessionId, source, signal, atSeq, fresh, prompt, draftRev } = request;
          signal.removeEventListener('abort', dismissQuestion);
          if (signal.aborted || ctx.sessions.binding(sessionId) !== source) return clearRequest();
          let archived = false;
          let childId;
          let partial;
          let navigation;
          try {
            const input = ctx.conversation.input.for(source.ctx).state.getSnapshot();
            const reason = preflight(ctx, source, input, fresh, canCreateGlobally) ?? (input.draftRev !== draftRev ? 'changed' : undefined);
            if (reason) {
              clearRequest();
              return report(ctx, sessionId, 'info', t(reason));
            }
            dialog.set({ stage: 'archiving' });
            // The main Agent may be idle while its children or jobs are still running.
            await ctx.uiWorkspace.archiveSession(sessionId, { stopActivity: true });
            archived = true;
            lifetime.signal.throwIfAborted();
            // DSH clears the archived main selection via selectPanel(null), aborting
            // the preflight navigation. Only claim a new navigation if still vacant.
            const otherView = Object.values(ctx.sessions.list.getSnapshot().byId)
              .some(row => row.id !== sessionId && row.retainedBy.mainView > 0);
            if (otherView || ctx.layout.panelInfo.getSnapshot().activePanelId !== null) throw new Error('Navigation changed');
            navigation = AbortSignal.any([lifetime.signal, ctx.layout.beginNavigation()]);
            dialog.set({ stage: 'branching' });
            try {
              childId = fresh ? await ctx.sessions.create(fresh)
                : await ctx.uiWorkspace.forkSession(sessionId, id => { childId = id; }, { atSeq, allowMigration: false });
            } catch (error) {
              // Unlike fork, create reports a published but unattached child only in the RPC error.
              const unattached = error?.rpcError?.code === 'session/workspace-attach-failed';
              if (unattached && !childId) {
                const id = error.rpcError.details?.sessionId;
                if (typeof id === 'string' && id !== sessionId) childId = id;
              }
              if (!childId) throw error;
              partial = unattached ? 'unattached' : 'partial';
            }
            navigation.throwIfAborted();
            await ctx.sessions.using(childId, { source: 'controllerOperation', signal: navigation }, ({ binding }) => {
              navigation.throwIfAborted();
              const child = binding.session.getSnapshot();
              if (child.openState !== 'open' || child.removed || child.running) throw new Error('Branch unavailable');
              const result = ctx.conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'keep' });
              if (result !== 'applied') throw new Error('Draft unavailable');
              toFocus.add(binding);
              ctx.uiWorkspace.openSession(childId);
            });
            clearRequest();
            const notices = [partial && t(partial), view.attachments && t('attachments')].filter(Boolean);
            if (notices.length) report(ctx, childId, partial ? 'error' : 'info', notices.join(' '));
          } catch (error) {
            const messages = [];
            if (!archived) messages.push('archiveFailed');
            else {
              if (!lifetime.signal.aborted) dialog.set({ stage: 'restoring' });
              if (childId) messages.push('incomplete');
              try {
                await ctx.uiWorkspace.unarchiveSession(sessionId);
                messages.push('restored');
              } catch {
                messages.push('restoreFailed');
              }
              if (messages.includes('restored') && navigation && !navigation.aborted) {
                try { ctx.uiWorkspace.openSession(sessionId); } catch { /* The sidebar still offers the source. */ }
              }
            }
            if (lifetime.signal.aborted) clearRequest();
            else dialog.set({ stage: 'failed', messages });
            ctx.logger.warn('branch-here: retract failed', error?.rpcError?.code ?? error?.name);
          }
        }

        ctx.effect(() => () => { lifetime.abort(); clearRequest(); }, 'branch-here: cancel pending UI');
        const actions = 'conversation.chat.user-actions';
        ctx.effect(() => ctx.slots.inject(actions, () => ctx.slots.register({
          name: actions, id: 'branch-here.retract', order: 90, locale: NS,
          inject: sessionId => ({ requestRewind: id => requestRewind(sessionId, id) }),
        }, RetractButton)), 'branch-here: sent message action');
        const nodes = 'conversation.chat.node';
        ctx.effect(() => ctx.slots.inject(nodes, () => ctx.slots.register({
          // A keyed slot renders the lowest priority. The built-in row uses 0.
          name: nodes, key: 'steering', priority: -10, locale: NS,
          inject: sessionId => ({
            requestRewind: id => requestRewind(sessionId, id),
          }),
        }, SteeringMessageView)), 'branch-here: steering message action');
        const overlay = 'shell.overlay';
        ctx.effect(() => ctx.slots.inject(overlay, () => ctx.slots.register({
          name: overlay, id: 'branch-here.confirm', locale: NS,
          inject: () => ({ hooks: { rewindDialog: dialog }, onClose: closeDialog, onConfirm: confirmRewind }),
        }, Overlay)), 'branch-here: confirm retraction');
        const dock = 'conversation.composer.dock';
        ctx.effect(() => ctx.slots.inject(dock, () => ctx.slots.register({
          name: dock, id: 'branch-here.draft',
          inject: sessionId => ({ focusDraft() {
            const binding = ctx.sessions.binding(sessionId);
            if (binding && toFocus.delete(binding)) ctx.conversation.input.for(binding.ctx).focus();
          } }),
        }, Composer)), 'branch-here: focus restored draft');

        const available = ({ sessionId }) => ctx.remoteAccess.source('session', sessionId, 'session/fork').getSnapshot();
        const failure = text => ({ kind: 'error', text });
        async function branch(sessionId, selectedSeq) {
          if (lifetime.signal.aborted) return failure(t('changed'));
          if (pending.has(sessionId)) return failure(t('branchBusy'));
          if (!available({ sessionId })) return failure(t('forkDenied'));
          const binding = ctx.sessions.binding(sessionId);
          if (!binding) return failure(t('changed'));
          const latest = latestCommittedSeq(binding);
          if (latest < 0) return failure(t('noEvent'));
          const atSeq = selectedSeq ?? latest;
          if (atSeq > latest) return failure(t('sequenceRange', { latest }));
          const navigation = AbortSignal.any([lifetime.signal, ctx.layout.beginNavigation()]);
          pending.add(sessionId);
          let createdId;
          try {
            let warning;
            try {
              const id = await ctx.uiWorkspace.forkSession(sessionId, child => { createdId = child; },
                { allowMigration: false, atSeq });
              createdId = id ?? createdId;
            } catch (error) {
              if (!createdId) return failure(t('forkFailed', { reason: errorReason(error, t) }));
              warning = t('createdButFollowupFailed', { reason: errorReason(error, t) });
            }
            if (!createdId || createdId === sessionId) return failure(t('forkFailed', { reason: t('unknownFailure') }));
            // A created child must not be duplicated by a retry after a rename
            // or navigation failure. Only navigate if the user has stayed here.
            if (!navigation.aborted) {
              try {
                ctx.uiWorkspace.openSession(createdId);
                if (warning) report(ctx, createdId, 'error', warning);
              } catch (error) {
                report(ctx, sessionId, 'error', t('createdCouldNotOpen', {
                  sessionId: createdId, reason: errorReason(error, t),
                }));
              }
            }
            return { kind: 'success' };
          } finally {
            pending.delete(sessionId);
          }
        }

        // The native composer awaits this exact claim. No Host command, chat
        // lifecycle row or command/executed notification sits between it and fork.
        function sequenceClaim({ sessionId }) {
          const binding = ctx.sessions.binding(sessionId);
          return {
            name: SEQUENCE, token: `${sequenceToken} `, hint: t('sequenceHint'),
            async submit(args, _scope, attachments = []) {
              const source = ctx.sessions.binding(sessionId);
              if (!source || source !== binding || lifetime.signal.aborted) return failure(t('changed'));
              const input = ctx.conversation.input.for(source.ctx).state.getSnapshot();
              if (attachments.length || input.attachmentIds.length) return failure(t('sequenceDraft'));
              const value = args.trim();
              if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return failure(t('sequenceInvalid'));
              return branch(sessionId, Number(value));
            },
          };
        }

        function beginSequence(session) {
          const binding = ctx.sessions.binding(session.sessionId);
          if (!binding) return;
          const input = ctx.conversation.input.for(binding.ctx);
          // Enter can run inside a Lexical update. Wait for the menu's token
          // removal and submission adjudication to commit before reading draftRev.
          const begin = () => {
            if (lifetime.signal.aborted || ctx.sessions.binding(session.sessionId) !== binding) return;
            const state = input.state.getSnapshot();
            if (state.claim?.name === SEQUENCE) return;
            if (state.draft.trim() || state.attachmentIds.length) return input.notify('error', t('sequenceDraft'));
            if (!input.beginCommand(sequenceClaim(session), { start: 0, end: 0, draftRev: state.draftRev })) {
              return input.notify('error', t('changed'));
            }
            input.focus();
          };
          setTimeout(begin, 0);
        }

        // commandUi owns the single menu row. The second source contributes
        // no rows and handles only typed arguments and restored command chips.
        ctx.effect(() => ctx.inputTriggers.registerSource({
          trigger: '/', name: 'branch-here.sequence', showGroupTitle: false,
          candidates: async () => [], onPick: () => undefined,
          matchSpace: (session, token) => token === sequenceToken ? { claim: sequenceClaim(session) } : undefined,
          matchClaim: async (session, token) => token === sequenceToken ? sequenceClaim(session) : undefined,
          async matchEnter(session, line, signal, envelope) {
            if (line.trim().split(/\s+/, 1)[0] !== sequenceToken) return;
            signal.throwIfAborted();
            if (envelope.attachments) throw new Error(t('sequenceDraft'));
            return { claim: sequenceClaim(session) };
          },
        }), 'branch-here: sequence input');

        ctx.effect(() => ctx.commandUi.register({
          name: 'fork-here',
          label: () => t('action'),
          description: () => t('description'),
          icon: BranchIcon,
          available,
          ui: { kind: 'action', run: async ({ sessionId }) => {
            if (pending.has(sessionId)) return;
            const result = await branch(sessionId);
            if (result.kind === 'error') report(ctx, sessionId, 'error', result.text);
          } },
        }), 'branch-here: composer action');
        ctx.effect(() => ctx.commandUi.register({
          name: SEQUENCE, label: () => t('sequenceAction'), description: () => t('sequenceDescription'),
          icon: BranchIcon, available, ui: { kind: 'action', run: beginSequence },
        }), 'branch-here: sequence action');
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'branch-here: dictionaries');
      },
    };
  },
});
