'use strict';
// Actions that only change this app: a task or a reminder. They go through the same proposal path as the ones that reach outside
// (src/brain/actions.js), so one an outside program suggested over MCP waits in the Inbox with its exact words and is made only when the
// user approves it. build() is the one place that checks the input, whoever proposed it.
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// local: true keeps a kind out of Actions.kinds() (the menu of what a promise can be sent to): these are not offered per promise
const HANDLERS = {
  'task.add': {
    label: 'Tasks', local: true,
    // { text, dueAt?, project?: name, basedOn?: { title } }: the project and the source are written into what is shown and kept in the task's words
    build({ text, dueAt = null, project = '', basedOn = null }) {
      const body = String(text || '').trim().slice(0, 400);
      if (!body) throw err('text is required');
      if (dueAt != null && !Number.isFinite(Number(dueAt))) throw err('dueAt must be a time');
      const words = project ? `${body} (${String(project).slice(0, 80)})`.slice(0, 400) : body;
      const lines = [dueAt != null ? `Due: ${day(Number(dueAt))}` : '', project ? `Project: ${project}` : '', basedOn?.title ? `Based on: ${basedOn.title}` : ''].filter(Boolean);
      return { title: `Add the task “${words.slice(0, 120)}”`, args: { text: words, dueAt: dueAt == null ? null : Number(dueAt), project: project || '', basedOn: basedOn || null, description: [`Task: ${words}`, ...lines].join('\n') } };
    },
    async run(args, { tasks }) { return { key: tasks.add({ text: args.text, dueAt: args.dueAt }).key }; },
  },
  'reminder.add': {
    label: 'Reminders', local: true,
    build({ text, dueAt }, { now = () => Date.now() } = {}) {
      const body = String(text || '').trim().slice(0, 300);
      if (!body) throw err('text is required');
      if (!(Number(dueAt) > now())) throw err('a reminder needs a time in the future');
      return { title: `Set the reminder “${body.slice(0, 120)}”`, args: { text: body, dueAt: Number(dueAt), description: `Reminder: ${body}\nWhen: ${new Date(Number(dueAt)).toISOString().slice(0, 16).replace('T', ' ')} (UTC)` } };
    },
    async run(args, { reminders }) { return { id: reminders.create({ text: args.text, dueAt: args.dueAt }).id }; },
  },
};

module.exports = { HANDLERS };
