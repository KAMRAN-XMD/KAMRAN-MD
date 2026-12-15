// store.js - ESM Version (only what antidel + vv use)
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const storeDir = path.join(process.cwd(), 'store');

const readJSON = async (file) => {
    try {
        const data = await fs.readFile(path.join(storeDir, file), 'utf8');
        return JSON.parse(data);
    } catch {
        return [];
    }
};

const writeJSON = async (file, data) => {
    await fs.mkdir(storeDir, { recursive: true });
    await fs.writeFile(path.join(storeDir, file), JSON.stringify(data, null, 2));
};

export const saveMessage = async (message) => {
    const jid = message?.key?.remoteJid;
    const id = message?.key?.id;
    if (!id || !jid || !message) return;

    const messages = await readJSON('message.json');
    const index = messages.findIndex((msg) => msg.id === id && msg.jid === jid);
    const timestamp = message.messageTimestamp ? message.messageTimestamp * 1000 : Date.now();

    if (index > -1) {
        messages[index].message = message;
        messages[index].timestamp = timestamp;
    } else {
        messages.push({ id, jid, message, timestamp });
    }
    await writeJSON('message.json', messages);
};

export const loadMessage = async (id) => {
    if (!id) return null;
    const messages = await readJSON('message.json');
    return messages.find((msg) => msg.id === id) || null;
};

// ===============================
// VIEW-ONCE STORE (permanent — never cleared)
// ===============================
export const saveViewOnce = async (message) => {
    try {
        if (!message?.key?.id || !message.message) return false;

        const payload = message.message;
        const wrapper = payload.viewOnceMessage
                      || payload.viewOnceMessageV2
                      || payload.viewOnceMessageV2Extension;
        const direct = payload.imageMessage?.viewOnce
                    || payload.videoMessage?.viewOnce
                    || payload.audioMessage?.viewOnce;
        const inner = payload.ephemeralMessage?.message || {};
        const innerVo = inner.viewOnceMessage || inner.viewOnceMessageV2 || inner.viewOnceMessageV2Extension;

        if (!wrapper && !direct && !innerVo) return false;

        const list = await readJSON('viewonce.json');
        const idx = list.findIndex(x => x.id === message.key.id);

        const entry = {
            id: message.key.id,
            chat: message.key.remoteJid,
            participant: message.key.participant || null,
            message,
            savedAt: Date.now(),
        };

        if (idx > -1) list[idx] = entry;
        else list.push(entry);

        await writeJSON('viewonce.json', list);
        return true;
    } catch {
        return false;
    }
};

export const loadViewOnce = async (id) => {
    if (!id) return null;
    const list = await readJSON('viewonce.json');
    return list.find(x => x.id === id) || null;
};

// Auto-clean: wipes message.json only (antidel cache)
// viewonce.json is NEVER touched
const autoClean = () => {
    setInterval(async () => {
        try {
            await writeJSON('message.json', []);
        } catch {}
    }, 5 * 60 * 1000);
};

autoClean();

export default {
    saveMessage,
    loadMessage,
    saveViewOnce,
    loadViewOnce,
};
