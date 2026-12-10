const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const uid = (p = '') => p + crypto.randomBytes(6).toString('hex');

function defaultData() {
  const botId = uid('bot_');
  return {
    settings: {
      userName: 'You',
      workspaceName: 'My Team',
      baseUrl: 'http://localhost:8000/v1',
      apiKey: '',
      model: '',
      temperature: 0.4,
      maxTokens: 0,
      toolMode: 'native', // native (OpenAI tools) | prompt (<tool_call> JSON in text)
      maxSteps: 15,
      sttBaseUrl: '',
      sttApiKey: '',
      sttModel: 'whisper-1',
      elevenApiKey: '',
      elevenVoiceId: '',
      elevenModel: 'eleven_flash_v2_5',
      elevenSttModel: 'scribe_v1',
      voiceLanguage: '',
      approvals: { send: true, spend: true, delete: true, publish: true },
      autoOpenComputer: true,
      tutorUrl: 'http://localhost:8000', // team tutor service (POST /tutor), not the agent LLM
    },
    bots: [
      {
        id: botId,
        name: 'Fixy',
        emoji: '✦',
        color: '#6cc4b0',
        blob: { shape: 0, color: '#6cc4b0' },
        pinned: true,
        role: 'AI agent',
        description: '',
        instructions: 'Help the user with whatever they ask. Work end to end with your tools and answer clearly.',
        tools: { browser: true, files: true, http: true, schedule: true, handoff: false },
        memory: [],
        skills: [],
        createdAt: Date.now(),
      },
    ],
    channels: [{ id: uid('ch_'), name: 'Fixy', kind: 'dm', botIds: [botId], createdAt: Date.now() }],
    messages: {},
    jobs: [],
  };
}

class Store {
  constructor(file) {
    this.file = file;
    this.timer = null;
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const d = defaultData();
      this.data.settings = { ...d.settings, ...this.data.settings, approvals: { ...d.settings.approvals, ...(this.data.settings?.approvals || {}) } };
      for (const k of ['bots', 'channels', 'jobs']) this.data[k] ||= [];
      this.data.messages ||= {};
    } catch {
      this.data = defaultData();
      this.flush();
    }
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }
  flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
  bot(id) { return this.data.bots.find((b) => b.id === id); }
  channel(id) { return this.data.channels.find((c) => c.id === id); }
  msgs(channelId) { return (this.data.messages[channelId] ||= []); }
  publicState() {
    const { messages, ...rest } = this.data;
    return rest;
  }
}

module.exports = { Store, uid };
