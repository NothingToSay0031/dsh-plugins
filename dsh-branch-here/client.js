window.__ModuleLoader__.load({
  id: '@local/dsh-branch-here',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'local.branch-here';
    const en = {
      action: 'Branch here',
      description: 'Create and open a branch from the latest committed event. Also available as /fork-here.',
      noEvent: 'This session has no committed event to branch from.',
      forkFailed: 'Could not create the session branch: {reason}',
      createdButFollowupFailed: 'The branch was created, but a follow-up step failed: {reason}',
      createdCouldNotOpen: 'The branch was created, but could not be opened. Open session {sessionId} from the sidebar. {reason}',
      unknownFailure: 'Unknown error',
    };
    const zh = {
      action: '从此处分支',
      description: '从最新已提交事件创建并打开分支会话。也可输入 /fork-here。',
      noEvent: '当前会话没有可分支的已提交事件。',
      forkFailed: '创建分支会话失败：{reason}',
      createdButFollowupFailed: '分支已创建，但后续步骤失败：{reason}',
      createdCouldNotOpen: '分支已创建，但未能打开。可从侧栏打开会话 {sessionId}。{reason}',
      unknownFailure: '未知错误',
    };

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
      inject: ['commandUi', 'sessions', 'uiWorkspace', 'conversation', 'remoteAccess', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        const pending = new Set();

        async function branch(session) {
          const sessionId = session.sessionId;
          if (pending.has(sessionId)) return;
          if (!ctx.remoteAccess.source('session', sessionId, 'session/fork').getSnapshot()) return;
          pending.add(sessionId);

          let createdId;
          try {
            const binding = ctx.sessions.binding(sessionId);
            if (binding === undefined) throw new Error(t('noEvent'));
            const atSeq = latestCommittedSeq(binding);
            if (atSeq < 0) throw new Error(t('noEvent'));

            const childId = await ctx.uiWorkspace.forkSession(
              sessionId,
              id => { createdId = id; },
              { allowMigration: false, atSeq },
            );
            createdId = childId;
            ctx.uiWorkspace.openSession(childId);
          } catch (error) {
            const reason = errorReason(error, t);
            if (createdId !== undefined) {
              let opened = false;
              try {
                ctx.uiWorkspace.openSession(createdId);
                opened = true;
              } catch (openError) {
                ctx.logger.warn('branch-here: created branch could not be opened');
                ctx.logger.warn(openError);
              }
              if (opened) {
                report(ctx, createdId, 'error', t('createdButFollowupFailed', { reason }));
              } else {
                report(ctx, sessionId, 'error', t('createdCouldNotOpen', { sessionId: createdId, reason }));
              }
            } else {
              report(ctx, sessionId, 'error', t('forkFailed', { reason }));
            }
            ctx.logger.warn('branch-here: session fork failed');
            ctx.logger.warn(error);
          } finally {
            pending.delete(sessionId);
          }
        }

        ctx.effect(() => ctx.commandUi.register({
          name: 'fork-here',
          label: () => t('action'),
          description: () => t('description'),
          icon: BranchIcon,
          available: session => ctx.remoteAccess.source('session', session.sessionId, 'session/fork').getSnapshot(),
          ui: { kind: 'action', run: session => { void branch(session); } },
        }), 'branch-here: composer action');
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'branch-here: dictionaries');
      },
    };
  },
});
