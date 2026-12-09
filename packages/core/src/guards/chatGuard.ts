// The guards of one conversation, created when it starts: its salt, what the visitor typed and what the
// site's tools returned so far, and the site's policy. The conversation loop asks it to check each
// question and each answer, and to put the instructions and the tool results in their envelopes on the
// way to the model, with each attached text file in its own. The interface asks it which links of an answer
// it may draw and which tools it shows.

import { attachedText, fileText, textOf } from '../chatContent.ts';
import type { ChatMessage, ContentPart, UserMessage } from '../types.ts';
import { linkAllowed, typedForm, validateAnswerWith } from './answerGuard.ts';
import type { AnswerContext, ConversationMemo } from './answerGuard.ts';
import { attachmentEnvelope, newSalt, systemPrompt, toolResultEnvelope } from './envelopes.ts';
import { compilePatterns } from './policy.ts';
import type { AnswerStop, AnswerVerdict, GuardPolicy, QuestionStop, QuestionVerdict } from './policy.ts';
import { validateContent } from './questionGuard.ts';

export interface ChatGuard {
  readonly salt: string;
  readonly policy: GuardPolicy;
  // The messages as the model reads them: the instructions, each tool result and each attached text file
  // in their envelopes.
  forModel(messages: ChatMessage[]): ChatMessage[];
  // Notes what the visitor typed and attached and what the tools returned in these messages, which the
  // answers may repeat.
  remember(messages: ChatMessage[]): void;
  checkQuestion(question: string | ContentPart[]): QuestionVerdict;
  // `partial` while the answer still streams.
  checkAnswer(answer: string, partial?: boolean): AnswerVerdict;
  linkAllowed(href: string): boolean;
  toolVisible(name: string): boolean;
}

// A question or an answer the guards stopped. The interface shows the site's safe answer in its place.
export class GuardStop extends Error {
  readonly stage: 'question' | 'answer';
  readonly reason: QuestionStop | AnswerStop;

  constructor(stage: 'question' | 'answer', reason: QuestionStop | AnswerStop) {
    super(`The ${stage} was stopped by a guard (${reason})`);
    this.name = 'GuardStop';
    this.stage = stage;
    this.reason = reason;
  }
}

// A visitor's message with each attached text file as text in its envelope. A PDF and an image reach the
// model as they are.
function enveloped(salt: string, message: UserMessage): UserMessage {
  if (typeof message.content === 'string') {
    return message;
  }
  return {
    ...message,
    content: message.content.map((part) => {
      const text = part.type === 'file' ? fileText(part) : null;
      return text === null || part.type !== 'file'
        ? part
        : { type: 'text', text: attachmentEnvelope(salt, part.name, text) };
    }),
  };
}

function forModel(salt: string, policy: GuardPolicy, messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    switch (message.role) {
      case 'system':
        return { role: 'system', content: systemPrompt({ salt, instructions: message.content, policy }) };
      case 'tool':
        return { ...message, content: toolResultEnvelope(salt, message.content) };
      case 'user':
        return enveloped(salt, message);
      default:
        return message;
    }
  });
}

// The context of each check of a conversation, with the memo of what it allowed. The visitor's text is joined
// and put in its typed form again only once the visitor adds to it, since a streaming answer is checked at each
// piece. The memo is emptied when what it was judged under changes: the policy's allowed hosts and emails,
// which a site may change in place, or the page's origin.
function checkContext(salt: string, policy: GuardPolicy, typed: readonly string[], returned: readonly string[]) {
  let visitorText = { parts: 0, text: '' };
  let judgedUnder = '';
  const memo: ConversationMemo = { links: new Set(), emails: new Set(), typed: '' };
  return (partial = false): { context: AnswerContext; memo: ConversationMemo } => {
    if (visitorText.parts !== typed.length) {
      visitorText = { parts: typed.length, text: typed.join('\n') };
      memo.typed = typedForm(visitorText.text);
    }
    const origin = globalThis.location?.origin;
    const under = JSON.stringify([origin, policy.allowedLinkHosts, policy.allowedEmails]);
    if (under !== judgedUnder) {
      judgedUnder = under;
      memo.links.clear();
      memo.emails.clear();
    }
    return { context: { salt, policy, visitorText: visitorText.text, toolResults: returned, origin, partial }, memo };
  };
}

export function createChatGuard(policy: GuardPolicy = {}): ChatGuard {
  // Read once here, so a pattern that is not a valid regular expression fails when the chat starts.
  compilePatterns([...policy.denyPatterns ?? [], ...policy.withholdPatterns ?? []]);
  const salt = newSalt();
  const typed: string[] = [];
  const returned: string[] = [];
  const seen = new WeakSet<ChatMessage>();
  const check = checkContext(salt, policy, typed, returned);
  return {
    salt,
    policy,
    forModel: (messages) => forModel(salt, policy, messages),
    remember: (messages) => {
      for (const message of messages.filter((item) => !seen.has(item))) {
        seen.add(message);
        if (message.role === 'user') {
          typed.push(textOf(message.content), ...attachedText(message.content));
        } else if (message.role === 'tool') {
          returned.push(message.content);
        }
      }
    },
    checkQuestion: (question) => validateContent(question, policy),
    checkAnswer: (answer, partial) => {
      const { context, memo } = check(partial);
      return validateAnswerWith(answer, context, memo);
    },
    linkAllowed: (href) => {
      const { context, memo } = check();
      return memo.links.has(href) || linkAllowed(href, context);
    },
    toolVisible: (name) => !policy.visibleTools || policy.visibleTools.includes(name),
  };
}
