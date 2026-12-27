import { describe, expect, it } from 'vitest';
import { parseAiChatOutput } from './aiActionParser';
import { runMockAiChat } from './mockChatEngine';

describe('parseAiChatOutput', () => {
  it('extracts structured workspace-action blocks and strips them from reply markdown', () => {
    const raw = [
      '已经帮你整理好了笔记。',
      '',
      '```workspace-action',
      JSON.stringify({
        kind: 'create_note',
        title: 'Rust 异步笔记',
        bodyMd: '# Rust 异步\n\n要点一',
        tags: ['Rust'],
      }),
      '```',
    ].join('\n');

    const parsed = parseAiChatOutput(raw);
    expect(parsed.reply).toBe('已经帮你整理好了笔记。');
    expect(parsed.actions).toHaveLength(1);
    expect(parsed.actions[0]).toEqual({
      kind: 'create_note',
      title: 'Rust 异步笔记',
      bodyMd: '# Rust 异步\n\n要点一',
      tags: ['Rust'],
    });
  });

  it('never propagates any password field from save_credential proposals', () => {
    const raw = [
      '请在本机安全卡片中输入密码。',
      '```workspace-action',
      JSON.stringify({
        kind: 'save_credential',
        serviceName: 'GitHub',
        loginUrl: 'https://github.com',
        username: 'alice@example.com',
        password: 'SHOULD_BE_STRIPPED',
      }),
      '```',
    ].join('\n');

    const parsed = parseAiChatOutput(raw);
    expect(parsed.actions).toHaveLength(1);
    expect(JSON.stringify(parsed.actions[0])).not.toContain('SHOULD_BE_STRIPPED');
    expect(parsed.actions[0]).toMatchObject({
      kind: 'save_credential',
      serviceName: 'GitHub',
      loginUrl: 'https://github.com',
      username: 'alice@example.com',
    });
  });
});

describe('runMockAiChat workflows', () => {
  it('supports topic discussion followed by summarize-to-note action', () => {
    const first = runMockAiChat({
      messages: [{ role: 'user', content: '帮我梳理 Rust 异步编程的核心概念' }],
    });
    expect(first.reply).toContain('Rust');
    expect(first.actions).toHaveLength(0);

    const summary = runMockAiChat({
      mode: 'summarize_to_note',
      messages: [
        { role: 'user', content: '帮我梳理 Rust 异步编程的核心概念' },
        { role: 'assistant', content: first.reply },
        { role: 'user', content: '把这段对话总结成笔记' },
      ],
    });
    expect(summary.actions).toHaveLength(1);
    expect(summary.actions[0].kind).toBe('create_note');
  });

  it('generates task/reminder, software, and safe vault credential cards', () => {
    const taskRes = runMockAiChat({
      messages: [{ role: 'user', content: '明天下午 3 点提醒我提交报销单，高优' }],
    });
    expect(taskRes.actions[0]).toMatchObject({ kind: 'create_task', priority: 'high' });

    const credRes = runMockAiChat({
      messages: [{ role: 'user', content: '帮我记一下 GitHub 账号，用户名 alice@example.com' }],
    });
    expect(credRes.actions[0]).toMatchObject({
      kind: 'save_credential',
      serviceName: 'GitHub',
      username: 'alice@example.com',
    });

    const swRes = runMockAiChat({
      messages: [{ role: 'user', content: '帮我收录软件 Raycast，官网 https://raycast.com，效率启动器' }],
    });
    expect(swRes.actions[0]).toMatchObject({
      kind: 'create_software',
      name: 'Raycast',
      website: 'https://raycast.com',
    });
  });
});
