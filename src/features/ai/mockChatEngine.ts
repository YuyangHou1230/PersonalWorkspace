import type { AiChatActionProposal, AiChatRequest, SoftwareType, TaskPriority, TaskRepeat } from '@/api/types';

function parseChineseTime(text: string): { dueAt: string | null; remindAt: string | null; repeat: TaskRepeat } {
  const now = new Date();
  let dayOffset = 0;
  let hasDate = false;

  if (text.includes('后天')) {
    dayOffset = 2;
    hasDate = true;
  } else if (text.includes('明天')) {
    dayOffset = 1;
    hasDate = true;
  } else if (text.includes('今天') || text.includes('今晚') || text.includes('今早')) {
    dayOffset = 0;
    hasDate = true;
  } else if (text.includes('下周')) {
    dayOffset = 7;
    hasDate = true;
  }

  let repeat: TaskRepeat = 'none';
  if (text.includes('每天') || text.includes('每日')) repeat = 'daily';
  else if (text.includes('每周') || text.includes('每星期')) repeat = 'weekly';
  else if (text.includes('每月')) repeat = 'monthly';

  let hour = 9;
  let minute = 0;
  let hasHour = false;

  const hmMatch = text.match(/(\d{1,2})\s*[:：点时]\s*(\d{1,2}|半)?/);
  if (hmMatch) {
    hour = Math.min(23, Math.max(0, Number(hmMatch[1])));
    if (hmMatch[2] === '半') minute = 30;
    else if (hmMatch[2]) minute = Math.min(59, Math.max(0, Number(hmMatch[2])));
    if ((text.includes('下午') || text.includes('晚上') || text.includes('今晚')) && hour < 12) {
      hour += 12;
    }
    hasHour = true;
  } else if (text.includes('下午')) {
    hour = 15;
    hasHour = true;
  } else if (text.includes('晚上') || text.includes('今晚')) {
    hour = 20;
    hasHour = true;
  } else if (text.includes('上午') || text.includes('早上')) {
    hour = 9;
    hasHour = true;
  }

  if (!hasDate && !hasHour) {
    return { dueAt: null, remindAt: null, repeat };
  }

  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute, 0, 0);
  if (!hasDate && target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  const isoStr = target.toISOString();
  return {
    dueAt: isoStr,
    remindAt: text.includes('提醒') || hasHour ? isoStr : null,
    repeat,
  };
}

function extractUrl(text: string): string | undefined {
  const m = text.match(/https?:\/\/[^\s，。；！？、)）]+/i);
  if (m) return m[0];
  // Avoid matching the domain inside an email address like alice@example.com.
  const withoutEmails = text.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '');
  const domain = withoutEmails.match(/\b([a-z0-9-]+\.(?:com|cn|io|so|app|dev|org|net|ai))\b/i);
  if (domain) return `https://${domain[1]}`;
  return undefined;
}

function extractTopicTitle(messages: AiChatRequest['messages']): string {
  const userMsgs = messages.filter((m) => m.role === 'user').map((m) => m.content.trim());
  const firstMeaningful =
    userMsgs.find((m) => !/^(总结|整理|写成笔记|保存为笔记|帮我总结)/.test(m)) ?? userMsgs[0] ?? '对话整理笔记';
  const cleaned = firstMeaningful
    .replace(/^(请|帮我|给我|我想|能否|可以)?\s*(聊聊|讲讲|介绍一下|解释一下|分析一下|写一篇关于|写一篇|写个|记录一下|记一篇)?\s*/, '')
    .replace(/(的笔记|成一篇笔记|成笔记|[？?！!。]+)$/g, '')
    .trim();
  return (cleaned || '对话主题总结').slice(0, 36);
}

export function runMockAiChat(
  request: AiChatRequest,
): { reply: string; actions: AiChatActionProposal[] } {
  const messages = request.messages;
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content.trim() ?? '';
  const attached = request.attachedNote ?? null;

  // 1. Summarize entire conversation into a Note
  if (
    request.mode === 'summarize_to_note' ||
    /(总结|整理|沉淀|归纳).{0,8}(笔记|文档)|写成.{0,4}笔记|保存为笔记/.test(lastUser)
  ) {
    const title = extractTopicTitle(messages);
    const userPoints = messages
      .filter((m) => m.role === 'user' && !/(总结|整理).{0,6}笔记/.test(m.content))
      .map((m) => `- ${m.content.trim().slice(0, 100)}`);
    const assistantSnippets = messages
      .filter((m) => m.role === 'assistant')
      .slice(-3)
      .map((m) => m.content.trim());

    const bodyParts = [
      `# ${title}`,
      '',
      '## 核心结论',
      assistantSnippets.length > 0
        ? assistantSnippets[assistantSnippets.length - 1].slice(0, 500)
        : `围绕「${title}」梳理了关键概念、实践要点与后续执行建议。`,
      '',
      '## 讨论脉络',
      ...(userPoints.length > 0 ? userPoints : [`- 主题：${title}`]),
      '',
      '## 下一步行动',
      '- [ ] 复核笔记中的关键细节并补充个人实践体会',
      '- [ ] 按需关联相关软件条目或设置跟进提醒',
    ];

    return {
      reply: `已经把刚才关于 **「${title}」** 的对话整理成结构化笔记草稿。你可以在下方卡片里微调标题、正文或保存位置，确认后一键写入笔记库。`,
      actions: [
        {
          kind: 'create_note',
          title,
          bodyMd: bodyParts.join('\n'),
          tags: ['AI整理'],
        },
      ],
    };
  }

  // 2. Save website / app account & password (zero-secret-leak vault card)
  if (/(账号|密码|登录信息|凭据|api\s*key|令牌|密钥)/i.test(lastUser) && /(记|存|保存|添加|新建|录)/.test(lastUser)) {
    const loginUrl = extractUrl(lastUser);
    const userMatch = lastUser.match(/(?:用户名|账号|邮箱|account|user(?:name)?)\s*[是为:：]?\s*([a-zA-Z0-9._%+-]+(?:@[a-zA-Z0-9.-]+)?)/i);
    const emailMatch = lastUser.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const username = userMatch?.[1] ?? emailMatch?.[0];

    const serviceMatch = lastUser.match(/(?:记一下|保存|存入|记录|添加|新建)\s*(?:一个|我的)?\s*([^\s，,。：:的]{2,24}?)\s*(?:的?账号|的?密码|网站|app|应用)/i);
    const hostFallback = loginUrl
      ? (() => {
          try {
            return new URL(loginUrl).hostname.replace(/^www\./, '').split('.')[0];
          } catch {
            return undefined;
          }
        })()
      : undefined;
    const serviceName = (serviceMatch?.[1] || hostFallback || '新网站账号').trim();

    return {
      reply: `好的，我已经帮你识别出 **${serviceName}** 的账号基本信息。\n\n出于安全边界，**真实密码不会发送给云端模型，也不会保存在聊天记录中**——请在下方安全卡片的本地密码框里填写（或一键生成强密码），确认后直接加密存入你的保险库。`,
      actions: [
        {
          kind: 'save_credential',
          serviceName,
          kindHint: /api\s*key|令牌|token/i.test(lastUser) ? 'api_key' : 'login',
          loginUrl,
          username,
        },
      ],
    };
  }

  // 3. Create Task / Reminder
  if (/(提醒我|设.{0,3}提醒|定.{0,3}提醒|待办|todo|任务|截止|记得)/i.test(lastUser)) {
    const { dueAt, remindAt, repeat } = parseChineseTime(lastUser);
    const priority: TaskPriority = /(紧急|高优|重要|务必|马上)/.test(lastUser)
      ? 'high'
      : /(不急|低优|有空)/.test(lastUser)
        ? 'low'
        : 'medium';

    const title = lastUser
      .replace(/^(请|帮我|给我)?\s*(明天|后天|今天|今晚|下周|每天|每周|每月)?\s*(上午|下午|晚上|早上)?\s*(\d{1,2}\s*[:：点时]\s*(\d{1,2}|半)?)?\s*(设个|设置|定个|加个|创建|新建|添加)?\s*(提醒我|提醒|待办|任务|高优待办|todo)[：:，,\s]*/i, '')
      .replace(/[。！!？?]+$/, '')
      .trim();

    const taskTitle = (title || lastUser).slice(0, 80);

    return {
      reply: `明白！我已为你准备好待办与提醒卡片：**「${taskTitle}」**。你可以确认或调整时间与优先级，点击确认后立即加入待办列表。`,
      actions: [
        {
          kind: 'create_task',
          title: taskTitle,
          priority,
          dueAt,
          remindAt: remindAt ?? dueAt,
          repeat,
        },
      ],
    };
  }

  // 4. Save Software
  if (/(收录|收藏|记一下|添加).{0,6}(软件|工具|网站|插件|扩展|应用)|https?:\/\//i.test(lastUser) && /(软件|工具|官网|扩展|ai\s*工具|效率)/i.test(lastUser)) {
    const website = extractUrl(lastUser);
    const nameMatch = lastUser.match(/(?:收录|收藏|记一下|添加|保存)\s*(?:一款|一下|软件|工具)?\s*([A-Za-z0-9\u4e00-\u9fa5._-]{2,30})/);
    const name = nameMatch?.[1] || (website ? new URL(website).hostname.replace(/^www\./, '') : '新工具');
    const softwareType: SoftwareType = /扩展|插件|extension/i.test(lastUser)
      ? 'extension'
      : /ai|模型|chat/i.test(lastUser)
        ? 'ai'
        : /网站|在线|web/i.test(lastUser)
          ? 'web'
          : 'desktop';
    return {
      reply: `已提取软件信息 **${name}**，请核对下方卡片里的官网、类型与用途，确认后保存到你的软件卡片库。`,
      actions: [
        {
          kind: 'create_software',
          name,
          softwareType,
          website,
          purpose: lastUser.slice(0, 120),
          status: 'want',
        },
      ],
    };
  }

  // 5. Write a new note directly
  if (/(帮我写|写一篇|新建.{0,4}笔记|记一篇笔记|起草)/.test(lastUser)) {
    const topic = extractTopicTitle([{ role: 'user', content: lastUser }]);
    const bodyMd = [
      `# ${topic}`,
      '',
      '## 背景与目标',
      `围绕「${topic}」整理的核心要点与实践清单。`,
      '',
      '## 关键要点',
      '1. **核心原则**：先明确边界与目标，再拆分可执行步骤。',
      '2. **落地做法**：从小范围试点验证开始，逐步迭代完善。',
      '3. **复盘沉淀**：记录踩坑点与最佳实践，方便后续检索复用。',
      '',
      '## 待办跟进',
      '- [ ] 补充具体细节与参考链接',
      '- [ ] 完成后归档或添加标签',
    ].join('\n');

    return {
      reply: `已经为你起草了笔记 **《${topic}》**，点击下方确认卡片即可直接保存到工作台笔记中。`,
      actions: [
        {
          kind: 'create_note',
          title: topic,
          bodyMd,
          tags: ['AI起草'],
        },
      ],
    };
  }

  // 6. Attached note summary / todos
  if (attached && /(总结|摘要|待办|提炼|润色|标题)/.test(lastUser)) {
    const isTodo = /待办|行动|todo/i.test(lastUser);
    const contentMd = isTodo
      ? '## 待办提取\n- [ ] 核对文中核心事项与截止节点\n- [ ] 跟进未完成的关键依赖项'
      : `## 摘要\n围绕「${attached.title || '当前笔记'}」提炼出核心结论：明确了目标范围、关键进展与下一步行动方向。`;
    return {
      reply: `结合你附带的笔记 **《${attached.title || '当前笔记'}》**，我已经整理好建议内容，确认后可直接追加到原文末尾（不会覆盖原内容）。`,
      actions: [
        {
          kind: 'append_note',
          itemId: attached.itemId,
          heading: isTodo ? 'AI 提取待办' : 'AI 摘要',
          contentMd,
        },
      ],
    };
  }

  // 7. General conversational Q&A (WorkBuddy-style topic exploration)
  const topic = extractTopicTitle([{ role: 'user', content: lastUser }]);
  const reply = [
    `关于 **「${topic}」**，可以从这 3 个角度快速理清：`,
    '',
    `1. **核心定位**：明确它解决的真实痛点以及适用边界，避免过度设计。`,
    `2. **关键实践**：拆成「最小闭环 → 持续迭代」两步，优先打通每天最高频的核心场景。`,
    `3. **落地建议**：把决策依据、踩坑记录和参考链接沉淀下来，形成可复用的个人知识库。`,
    '',
    `你可以继续追问细节；聊完随时点底部的 **「把这段对话总结成笔记」**，我会把整段讨论整理成一篇结构化 Markdown 笔记存进工作台。`,
  ].join('\n');

  return { reply, actions: [] };
}
