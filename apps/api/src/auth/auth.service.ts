import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { GENESIS_HASH } from "@glance/ledger";
import { verifyMessage, type Hex } from "viem";
import { generateSiweNonce, parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { CONFIG, type Config } from "../config.js";
import { Db } from "../db.js";
import { fail } from "../http.js";

export interface SessionUser {
  id: string;
  address: string;
}

const START_BALANCE = "10000";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Sign-In with Ethereum. The wallet only signs a login message; the API never sees a private key. */
@Injectable()
export class AuthService {
  constructor(@Inject(Db) private readonly db: Db, @Inject(CONFIG) private readonly config: Config) {}

  async nonce(): Promise<{ nonce: string }> {
    const nonce = generateSiweNonce();
    await this.db.query("DELETE FROM auth_nonces WHERE expires_at < now()");
    await this.db.query("INSERT INTO auth_nonces VALUES ($1, now() + interval '10 minutes')", [nonce]);
    return { nonce };
  }

  async verify(message: string, signature: string) {
    const siwe = parseSiweMessage(message), { address, nonce, domain, uri } = siwe;
    const denied = () => fail(401, "invalid_signature", "The sign-in message or signature is not valid");
    if (!address || !nonce || !domain || !uri) throw denied();
    // The message must name one of our own sites, so a login signed for another site cannot be replayed here.
    const origin = this.config.WEB_ORIGINS.find((o) => new URL(o).host === domain);
    if (!origin || !URL.canParse(uri) || new URL(uri).origin !== origin) throw denied();
    if (!validateSiweMessage({ message: siwe, domain, nonce })) throw denied();
    if (!(await verifyMessage({ address, message, signature: signature as Hex }).catch(() => false))) throw denied();

    const token = randomBytes(32).toString("base64url");
    return this.db.tx(async (q) => {
      const used = await q.query("DELETE FROM auth_nonces WHERE nonce = $1 AND expires_at > now()", [nonce]);
      if (used.rowCount !== 1) throw denied();
      const { rows: [user] } = await q.query<{ id: string }>(
        "INSERT INTO users (address) VALUES ($1) ON CONFLICT (address) DO UPDATE SET address = EXCLUDED.address RETURNING id", [address.toLowerCase()]);
      await q.query("INSERT INTO accounts (user_id, balance, ledger_head) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [user!.id, START_BALANCE, GENESIS_HASH]);
      await q.query("DELETE FROM sessions WHERE expires_at < now()");
      const { rows: [s] } = await q.query<{ expires_at: Date }>(
        "INSERT INTO sessions VALUES ($1, $2, now() + interval '7 days') RETURNING expires_at", [hash(token), user!.id]);
      return { token, address: address.toLowerCase(), expiresAt: s!.expires_at.getTime() };
    });
  }

  async session(token: string): Promise<SessionUser | null> {
    const { rows } = await this.db.query<SessionUser>(
      "SELECT u.id, u.address FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()", [hash(token)]);
    return rows[0] ?? null;
  }

  async logout(token: string): Promise<void> {
    await this.db.query("DELETE FROM sessions WHERE token_hash = $1", [hash(token)]);
  }
}
