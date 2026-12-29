import { EventEmitter } from "node:events";
import { Injectable } from "@nestjs/common";
import type { LedgerEntry, Market } from "@glance/shared";

interface EventMap {
  /** Fresh market data arrived for these markets. */
  markets: [Market[]];
  ledger: [userId: string, entry: LedgerEntry];
  /** Positions or balance changed. */
  account: [userId: string];
  algo: [userId: string];
}

/** In-process events between the trading services and the WebSocket layer. */
@Injectable()
export class Events extends EventEmitter<EventMap> {}
