import { Client } from 'ldapts';
import { createHmac, timingSafeEqual } from 'node:crypto';

const LDAP_URL = process.env.LDAP_URL || 'ldap://192.168.123.1:389';
const LDAP_BASE = process.env.LDAP_BASE || 'dc=cours,dc=lan';
const LDAP_PEOPLE = process.env.LDAP_PEOPLE || 'ou=people,dc=cours,dc=lan';
const TOKEN_SECRET = process.env.TOKEN_SECRET || 'jeux-cours-lan-dev-secret';
const TOKEN_TTL = 12 * 3600; // 12 h

export interface LdapUser {
  uid: string;
  cn: string;
}

/** Recherche le DN puis bind simple avec les identifiants fournis */
export async function ldapAuthenticate(uid: string, password: string): Promise<LdapUser | null> {
  const client = new Client({ url: LDAP_URL, timeout: 8000, connectTimeout: 8000 });
  try {
    await client.bind('', ''); // bind anonyme pour la recherche
    const { searchEntries } = await client.search(LDAP_PEOPLE, {
      scope: 'sub',
      filter: `(uid=${uid.replace(/[()*]/g, '\\$1')})`,
      attributes: ['uid', 'cn'],
    });
    if (searchEntries.length === 0) return null;
    const entry = searchEntries[0];
    const dn = entry.dn;
    const cn = String(entry.cn ?? uid);
    // bind réel avec les identifiants fournis
    const auth = new Client({ url: LDAP_URL, timeout: 8000, connectTimeout: 8000 });
    try {
      await auth.bind(dn, password);
    } catch {
      return null; // mauvais mot de passe
    } finally {
      await auth.unbind().catch(() => {});
    }
    return { uid, cn };
  } catch (e: any) {
    // annuaire injoignable : on préfère échouer proprement
    console.error('[ldap] auth error:', e?.message ?? e);
    return null;
  } finally {
    await client.unbind().catch(() => {});
  }
}

/** Liste les personnes de l'annuaire (pour inviter un ami) */
export async function listUsers(limit = 500): Promise<LdapUser[] | null> {
  const client = new Client({ url: LDAP_URL, timeout: 8000, connectTimeout: 8000 });
  try {
    await client.bind('', ''); // bind anonyme
    const { searchEntries } = await client.search(LDAP_PEOPLE, {
      scope: 'sub',
      filter: '(objectclass=inetOrgPerson)',
      attributes: ['uid', 'cn'],
      sizeLimit: limit,
    });
    return searchEntries
      .map((e) => ({ uid: String(e.uid ?? ''), cn: String(e.cn ?? e.uid ?? '') }))
      .filter((u) => u.uid)
      .sort((a, b) => a.cn.localeCompare(b.cn));
  } catch (e: any) {
    console.error('[ldap] list error:', e?.message ?? e);
    return null;
  } finally {
    await client.unbind().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Tokens signés (HMAC), pattern du portail OVH-like
// ---------------------------------------------------------------------------
export function signToken(uid: string): string {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL;
  const payload = `${uid}:${exp}`;
  const sig = createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex').slice(0, 32);
  return `tok-${Buffer.from(payload).toString('base64url')}.${sig}`;
}

export function verifyToken(token: string): string | null {
  try {
    const m = /^tok-([A-Za-z0-9_-]+)\.([0-9a-f]{32})$/.exec(token ?? '');
    if (!m) return null;
    const payload = Buffer.from(m[1], 'base64url').toString();
    const [uid, expRaw] = payload.split(':');
    const exp = Number(expRaw);
    if (!uid || !exp || exp < Math.floor(Date.now() / 1000)) return null;
    const expected = createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex').slice(0, 32);
    if (!timingSafeEqual(Buffer.from(m[2]), Buffer.from(expected))) return null;
    return uid;
  } catch {
    return null;
  }
}
