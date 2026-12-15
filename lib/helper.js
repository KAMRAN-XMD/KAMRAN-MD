// lib/
import { proto } from 'baileys';

const S_WHATSAPP_NET = '@s.whatsapp.net';
const MEX_METADATA_QUERY_ID = '6563316087068696'; // Baileys QueryIds.METADATA

export async function getChannelJid(conn, inviteOrLink) {
    if (!conn || !inviteOrLink) return null;

    // Accept either a raw invite code or a full link
    let inviteId = inviteOrLink;
    if (typeof inviteOrLink === 'string' && inviteOrLink.includes('whatsapp.com/channel/')) {
        const m = inviteOrLink.match(/whatsapp\.com\/channel\/([\w-]+)/);
        inviteId = m ? m[1] : null;
    }
    if (!inviteId) return null;

    // ---------- 1. New mex method (primary) ----------
    const viaMex = await getChannelJidViaMex(conn, inviteId);
    if (viaMex) return viaMex;

    // ---------- 2. Old newsletterMetadata (fallback) ----------
    const viaMeta = await getChannelJidViaMetadata(conn, inviteId);
    if (viaMeta) return viaMeta;

    return null;
}

// ---------- Mex query (Erfan-style, parses binary) ----------
async function getChannelJidViaMex(conn, inviteId) {
    try {
        const variables = {
            fetch_creation_time: true,
            fetch_full_image: true,
            fetch_viewer_metadata: true,
            input: { key: inviteId, type: 'INVITE' }
        };
        const result = await conn.query({
            tag: 'iq',
            attrs: { id: conn.generateMessageTag(), type: 'get', to: S_WHATSAPP_NET, xmlns: 'w:mex' },
            content: [{
                tag: 'query',
                attrs: { query_id: MEX_METADATA_QUERY_ID },
                content: Buffer.from(JSON.stringify({ variables }), 'utf-8')
            }]
        });

        const child = Array.isArray(result?.content)
            ? result.content.find(c => c && c.tag === 'result')
            : null;
        if (!child || child.content == null) return null;

        const raw = Buffer.isBuffer(child.content)
            ? child.content.toString('latin1')
            : (typeof child.content === 'string' ? child.content : '');
        if (!raw) return null;

        // Try JSON first
        try {
            const res = JSON.parse(raw)?.data?.xwa2_newsletter;
            if (res?.id) return res.id;
        } catch (_) { /* binary — fall through */ }

        // Binary fallback: scan for newsletter JID pattern
        const m = raw.match(/(120363\d{12})@newsletter/) || raw.match(/(120363\d{12})/);
        return m ? m[1] + '@newsletter' : null;
    } catch (e) {
        return null;
    }
}

// ---------- Old Baileys newsletterMetadata (fallback) ----------
async function getChannelJidViaMetadata(conn, inviteId) {
    try {
        if (typeof conn.newsletterMetadata !== 'function') return null;
        const meta = await conn.newsletterMetadata('invite', inviteId);
        return meta?.id || null;
    } catch (e) {
        return null;
    }
}

// ==================== CHANNEL INFO (uses getChannelJid) ====================
export async function getChannelInfo(conn, input) {
    let channelJid = null;
    let channelName = '';
    let inviteId = null;

    if (input.includes('whatsapp.com/channel/')) {
        const match = input.match(/whatsapp\.com\/channel\/([\w-]+)/);
        if (!match) return null;
        inviteId = match[1];

        channelJid = await getChannelJid(conn, inviteId);
        if (!channelJid) return null;

        // Try to get name (optional — non-fatal if it fails)
        try {
            if (typeof conn.newsletterMetadata === 'function') {
                const meta = await conn.newsletterMetadata('jid', channelJid);
                channelName = meta?.name || channelJid.split('@')[0];
            } else {
                channelName = channelJid.split('@')[0];
            }
        } catch (_) {
            channelName = channelJid.split('@')[0];
        }
    } else if (input.includes('@newsletter')) {
        channelJid = input;
        channelName = input.split('@')[0];
    } else {
        // Bare invite code
        channelJid = await getChannelJid(conn, input);
        if (!channelJid) return null;
        channelName = channelJid.split('@')[0];
    }

    return { channelJid, channelName, inviteId };
}

// ==================== BINARY NODE HELPERS ====================
export function getBinaryNodeChild(node, childTag) {
    if (!node || !Array.isArray(node.content)) return undefined;
    return node.content.find(child => child.tag === childTag);
}

export function getBinaryNodeChildren(node, childTag) {
    if (!node || !Array.isArray(node.content)) return [];
    return node.content.filter(child => child.tag === childTag);
}

// ==================== FETCH CHANNEL POST ====================
export async function fetchChannelPost(conn, channelJid, serverId) {
    const result = await conn.query({
        tag: 'iq',
        attrs: { id: conn.generateMessageTag(), type: 'get', xmlns: 'newsletter', to: S_WHATSAPP_NET },
        content: [{ tag: 'messages', attrs: { count: '1', type: 'jid', jid: channelJid, before: String(Number(serverId) + 1) } }]
    });

    const messagesNode = getBinaryNodeChild(result, 'messages');
    if (!messagesNode) return null;
    const msgNode = getBinaryNodeChildren(messagesNode, 'message')[0];
    if (!msgNode) return null;

    const plaintextNode = getBinaryNodeChild(msgNode, 'plaintext');
    if (!plaintextNode?.content) return null;

    const buffer = typeof plaintextNode.content === 'string'
        ? Buffer.from(plaintextNode.content, 'binary')
        : Buffer.from(plaintextNode.content);

    return proto.Message.decode(buffer).toJSON();
}

// ==================== POLL HELPERS ====================
export function extractPoll(postMessage) {
    if (!postMessage) return null;

    const pc = postMessage.pollCreationMessageV3
            || postMessage.pollCreationMessageV2
            || postMessage.pollCreationMessageV4
            || postMessage.pollCreationMessageV5
            || postMessage.pollCreationMessageV6
            || postMessage.pollCreationMessage;

    if (!pc) return null;
    const options = pc.options || [];
    if (options.length === 0) return null;

    return {
        name: pc.name || 'Unknown Poll',
        options: options,
        selectableCount: pc.selectableOptionsCount || 1
    };
}

export function resolvePollChoice(input, options) {
    if (!input || !options || options.length === 0) return null;

    if (/^\d+$/.test(input)) {
        const idx = parseInt(input, 10) - 1;
        if (idx >= 0 && idx < options.length) return options[idx].optionName;
    }
    if (/^[a-zA-Z]$/.test(input)) {
        const idx = input.toLowerCase().charCodeAt(0) - 97;
        if (idx >= 0 && idx < options.length) return options[idx].optionName;
    }
    const hit = options.find(o => o.optionName === input);
    if (hit) return hit.optionName;

    return null;
}

// ==================== URL HELPERS ====================
export function isValidChannelPostUrl(url) {
    const pattern = /^https?:\/\/(?:www\.)?whatsapp\.com\/channel\/[a-zA-Z0-9]+\/\d+$/;
    return pattern.test(url);
}

export function extractIdsFromUrl(url) {
    const match = url.match(/\/channel\/([a-zA-Z0-9]+)\/(\d+)/);
    if (match) return { channelId: match[1], postId: match[2] };
    return null;
}

// ==================== SERVER SELECTION HELPERS ====================
export function parseServerSelection(input) {
    if (!input) return { type: 'all', servers: null };

    const specificMatch = input.match(/^#([\d\/]+)$/);
    if (specificMatch) {
        const numbers = specificMatch[1].split('/').map(n => parseInt(n)).filter(n => !isNaN(n) && n > 0);
        if (numbers.length > 0) return { type: 'specific', servers: numbers };
    }

    const firstMatch = input.match(/^&(\d+)$/);
    if (firstMatch) {
        const count = parseInt(firstMatch[1]);
        if (count > 0) return { type: 'first', count: count };
    }

    const rangeMatch = input.match(/^&(\d+)\+(\d+)$/);
    if (rangeMatch) {
        const start = parseInt(rangeMatch[1]);
        const end = parseInt(rangeMatch[2]);
        if (start > 0 && end > 0 && start <= end) return { type: 'range', start: start, end: end };
    }

    return { type: 'all', servers: null };
}

export function getSelectedServers(servers, selection) {
    if (!selection || selection.type === 'all') return servers;
    if (selection.type === 'specific') {
        const selected = [];
        for (const num of selection.servers) {
            if (num <= servers.length) selected.push(servers[num - 1]);
        }
        return selected;
    }
    if (selection.type === 'first') return servers.slice(0, selection.count);
    if (selection.type === 'range') {
        const start = Math.max(0, selection.start - 1);
        const end = Math.min(servers.length, selection.end);
        return servers.slice(start, end);
    }
    return servers;
}

export function getServerSelectionExplanation(selection, totalServers) {
    if (!selection || selection.type === 'all') return `🌐 *All ${totalServers} servers*`;
    if (selection.type === 'specific') return `🎯 *Specific servers:* #${selection.servers.join('/')}`;
    if (selection.type === 'first') return `🎯 *First ${selection.count} servers*`;
    if (selection.type === 'range') return `🎯 *Servers ${selection.start} to ${selection.end}*`;
    return `🌐 *All ${totalServers} servers*`;
}

// ==================== EMOJI HELPERS ====================
export const DEFAULT_EMOJIS = [
    '🤹🏻‍♀️', '❤️', '💗', '🖇️', '🫂', '🚩', '👀', '🤌🏻', '💅🏻', '🥹',
    '🐣', '🦋', '🌷', '🌚', '🌝', '🌖', '🌈', '🫧', '🌊', '😭',
    '🔥', '🪐', '🪺', '🦢', '🕷️', '🙈', '💍', '🫀', '💘', '🤍',
    '♥️', '🍓', '🫐', '🍇', '🍫', '🍾', '🍸', '✨', '🌎', '🌼',
    '🌸', '🌜', '🍃', '🦩', '🦄', '🎗️', '⛓️', '💌', '🎀', '🔖',
    '🔐', '🧸', '🩵'
];

export function parseEmojis(input) {
    let emojis = [];
    const parts = input.split(',').map(p => p.trim()).filter(p => p);
    for (const part of parts) {
        const emojiRegex = /[\p{Emoji}\u200d]/u;
        if (emojiRegex.test(part)) emojis.push(part);
    }
    return emojis;
}

export function validateEmojis(emojis, isDefault = false) {
    if (!emojis || emojis.length === 0) {
        return { valid: false, error: '❌ *No valid emojis found!*\n*Example:* .chreact https://whatsapp.com/channel/ID/123 😂,❤️,🔥' };
    }
    if (isDefault) return { valid: true, emojis };
    const consecutiveEmojisRegex = /[\p{Emoji}\u200d]{2,}/u;
    const hasConsecutive = emojis.some(e => consecutiveEmojisRegex.test(e));
    if (hasConsecutive) {
        return { valid: false, error: '❌ *Invalid format! Please separate all emojis with commas*\n*Example:* .chreact link 😂,❤️,🔥,👏,😮' };
    }
    return { valid: true, emojis };
}

// ==================== BLOCKED CHANNELS & STATUS ====================
export const BLOCKED_CHANNEL_IDS = ['0029Vb7S73B3WHTb3zlhGg0K'];

export const BLOCKED_MESSAGES = [
    '❌ *Bap ko bhaj Tara bas ki bat nahi ha, aukat me rah*',
    '❌ *Nikal yahan se, tera baap ka channel nahi hai yeh*',
    '❌ *Yahan teri aukat nahi hai*',
    '❌ *o le le mara bata reacts laga raha hai',
    '❌ *Had me rah bhai - tara bas ki bat nahi*',
    '❌ *bhaag yahan se*',
    '❌ *Apni aukat dekh, fer try kr*',
    '❌ *Ya channel taru aukat sa bahar hai*',
    '❌ *Owner sa panga not changa*',
    '❌ *Nikal Phali Fursat ma Nikal Yaha Sa*'
];

export function getRandomBlockedMessage() {
    return BLOCKED_MESSAGES[Math.floor(Math.random() * BLOCKED_MESSAGES.length)];
}

export function isBlockedChannel(channelId) {
    return BLOCKED_CHANNEL_IDS.includes(channelId);
}

export function getCountStatus(count) {
    if (count === 50) return '🔴';
    if (count >= 40) return '🟣';
    if (count >= 30) return '🟡';
    if (count >= 20) return '🟠';
    if (count >= 10) return '🔵';
    return '🟢';
}
