import { McpServer, type CallToolResult, type ServerContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  getJournals,
  getJournal,
  createJournal,
  updateJournal,
  deleteJournal,
  getExpenses,
  exportExpenses,
  deleteExpensesByRange,
  createExpense,
  updateExpense,
  deleteExpense,
  getExpenseById,
  getHealthRecords,
  createHealthRecord,
  updateHealthRecord,
  deleteHealthRecord,
  getHealthById,
  getVaultItems,
  getVaultSecret,
  createVaultItem,
  exportVault
} from "./repository";
import type { UserProfile } from "../shared/domain";
import type { Env } from "./env";

type AuthContext = { user: UserProfile; env: Env };

function getAuthContext(ctx: ServerContext): AuthContext {
  const extra = ctx.http?.authInfo?.extra as AuthContext | undefined;
  if (!extra || !extra.user || !extra.env) {
    throw new Error("Unauthorized context");
  }
  return extra;
}

function toText(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

/**
 * Today's date (YYYY-MM-DD) in the user's timezone. The Worker runtime runs
 * in UTC, so a bare `toLocaleDateString` would report yesterday during the
 * user's early morning (e.g. 05:51 in Asia/Taipei is still the previous UTC
 * day).
 */
export function todayInTimeZone(timeZone: string | undefined, now: Date = new Date()): string {
  try {
    return now.toLocaleDateString("sv-SE", { timeZone: timeZone || "UTC" });
  } catch {
    return now.toLocaleDateString("sv-SE", { timeZone: "UTC" });
  }
}

/**
 * Resolve the `date` stored for a health record to a full UTC ISO timestamp,
 * matching what the web UI and the internal agent store.
 *
 * - Omitted: the current time (not just today's date).
 * - With `Z` or an explicit offset: normalized to UTC.
 * - Naive datetime (`YYYY-MM-DDTHH:mm[:ss]`): interpreted in the user's
 *   timezone, since callers naturally report their local measurement time.
 * - Date only (`YYYY-MM-DD`): noon in the user's timezone, so the displayed
 *   calendar date is preserved in every timezone.
 */
export function resolveHealthRecordDate(
  date: string | undefined,
  timeZone: string | undefined,
  now: Date = new Date(),
): string {
  if (!date) return now.toISOString();

  const value = date.trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid date: ${date}`);
    return parsed.toISOString();
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(value);
  if (!match) throw new Error(`Invalid date: ${date}`);

  const [, year, month, day, hour = "12", minute = "00", second = "00", millis = "0"] = match;
  const localAsUtc = new Date(
    Date.UTC(+year, +month - 1, +day, +hour, +minute, +second, +millis.padEnd(3, "0")),
  );
  // Reject overflow dates such as 2026-02-30 instead of silently rolling over.
  if (
    localAsUtc.getUTCFullYear() !== +year ||
    localAsUtc.getUTCMonth() !== +month - 1 ||
    localAsUtc.getUTCDate() !== +day ||
    localAsUtc.getUTCHours() !== +hour ||
    localAsUtc.getUTCMinutes() !== +minute ||
    localAsUtc.getUTCSeconds() !== +second
  ) {
    throw new Error(`Invalid date: ${date}`);
  }

  try {
    const targetLocal = localAsUtc
      .toLocaleString("sv-SE", { timeZone: timeZone || "Asia/Taipei" })
      .replace(" ", "T");
    const offset = new Date(`${targetLocal}Z`).getTime() - localAsUtc.getTime();
    return new Date(localAsUtc.getTime() - offset).toISOString();
  } catch {
    // Unknown timezone: treat the naive value as UTC rather than failing.
    return localAsUtc.toISOString();
  }
}

export function createMcpServer() {
  const server = new McpServer({
    name: "lifeos",
    version: "1.0.0",
  });

  // --- Journal tools ---
  server.registerTool(
    "journal_ls",
    {
      description: "List all journals",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(500).optional().describe("Limit number of entries (1-500, default 20)"),
        offset: z.number().int().min(0).max(100000).optional().describe("Offset for pagination"),
      }),
    },
    async ({ limit, offset }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      return toText(await getJournals(env.DB, user, limit ?? 20, offset ?? 0));
    }
  );

  server.registerTool(
    "journal_get",
    {
      description: "Get a journal entry by ID",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Journal entry ID"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const entry = await getJournal(env.DB, user, id);
      if (!entry) throw new Error(`Journal ${id} not found.`);
      return toText(entry);
    }
  );

  server.registerTool(
    "journal_create",
    {
      description: "Create a new journal entry",
      inputSchema: z.object({
        content: z.string().describe("Journal content"),
        tags: z.string().optional().describe("Tags (comma separated)"),
      }),
    },
    async ({ content, tags }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const tagList = typeof tags === "string" ? tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
      await createJournal(env.DB, user, content, tagList);
      return toText({ ok: true, message: "Journal entry created successfully!" });
    }
  );

  server.registerTool(
    "journal_update",
    {
      description: "Update a journal entry",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Journal entry ID"),
        content: z.string().describe("New journal content"),
        tags: z.string().optional().describe("Tags (comma separated)"),
      }),
    },
    async ({ id, content, tags }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const tagList = typeof tags === "string" ? tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
      await updateJournal(env.DB, id, user, content, tagList);
      return toText({ ok: true, message: `Journal entry ${id} updated successfully!` });
    }
  );

  server.registerTool(
    "journal_delete",
    {
      description: "Delete a journal entry",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Journal entry ID"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      await deleteJournal(env.DB, id, user);
      return toText({ ok: true, message: `Journal entry ${id} deleted successfully!` });
    }
  );

  // --- Finance tools ---
  server.registerTool(
    "finance_ls",
    {
      description: "List all expenses",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(500).optional().describe("Limit number of entries (1-500, default 20)"),
        offset: z.number().int().min(0).max(100000).optional().describe("Offset for pagination"),
      }),
    },
    async ({ limit, offset }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      return toText(await getExpenses(env.DB, user, limit ?? 20, offset ?? 0));
    }
  );

  server.registerTool(
    "finance_get",
    {
      description: "Get an expense by ID",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Expense ID"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const entry = await getExpenseById(env.DB, user, id);
      if (!entry) throw new Error(`Expense ${id} not found.`);
      return toText(entry);
    }
  );

  server.registerTool(
    "finance_create",
    {
      description: "Create a new expense",
      inputSchema: z.object({
        amount: z.number().describe("Amount"),
        category: z.string().describe("Category"),
        note: z.string().optional().describe("Note"),
        date: z.string().optional().describe("Date (YYYY-MM-DD; omit for today in your timezone)"),
      }),
    },
    async ({ amount, category, note, date }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      await createExpense(env.DB, user, {
        amount: Number(amount),
        category,
        note: note || "",
        date: date || todayInTimeZone(user.timezone),
      });
      return toText({ ok: true, message: "Expense created successfully!" });
    }
  );

  server.registerTool(
    "finance_update",
    {
      description:
        "Update an expense. `amount` and `category` are required; omitted `note`/`date` keep their existing values (they are NOT cleared or reset to today).",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Expense ID"),
        amount: z.number().describe("New amount"),
        category: z.string().describe("New category"),
        note: z.string().optional().describe("New note (omit to keep the existing note)"),
        date: z.string().optional().describe("Date (YYYY-MM-DD; omit to keep the existing date)"),
      }),
    },
    async ({ id, amount, category, note, date }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const existing = await getExpenseById(env.DB, user, id);
      if (!existing) throw new Error(`Expense ${id} not found.`);
      await updateExpense(env.DB, id, user, {
        amount: Number(amount),
        category,
        note: note !== undefined ? note : existing.note,
        date: date ?? existing.date,
      });
      return toText({ ok: true, message: `Expense ${id} updated successfully!` });
    }
  );

  server.registerTool(
    "finance_delete",
    {
      description: "Delete an expense",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Expense ID"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      await deleteExpense(env.DB, id, user);
      return toText({ ok: true, message: `Expense ${id} deleted successfully!` });
    }
  );

  server.registerTool(
    "finance_export",
    {
      description:
        "Export expense records filtered by date range and optional category. Date filters are inclusive (a date-only endDate includes the whole day). Results are capped at 500 rows per call; use offset to page.",
      inputSchema: z.object({
        startDate: z.string().optional().describe("Start date filter (YYYY-MM-DD)"),
        endDate: z.string().optional().describe("End date filter (YYYY-MM-DD, inclusive)"),
        category: z.string().optional().describe("Category filter"),
        limit: z.number().int().min(1).max(500).optional().describe("Max rows to return (1-500, default 500)"),
        offset: z.number().int().min(0).max(100000).optional().describe("Offset for pagination"),
      }),
    },
    async ({ startDate, endDate, category, limit, offset }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      return toText(await exportExpenses(env.DB, user, { startDate, endDate, category, limit: limit ?? 500, offset }));
    }
  );

  server.registerTool(
    "finance_delete_range",
    {
      description: "Delete expense records filtered by date range and optional category (At least one filter is required)",
      inputSchema: z.object({
        startDate: z.string().optional().describe("Start date filter (YYYY-MM-DD)"),
        endDate: z.string().optional().describe("End date filter (YYYY-MM-DD)"),
        category: z.string().optional().describe("Category filter"),
      }),
    },
    async ({ startDate, endDate, category }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const result = await deleteExpensesByRange(env.DB, user, { startDate, endDate, category });
      return toText({ ok: true, message: `Deleted ${result.deletedCount} expense record(s).`, deletedCount: result.deletedCount });
    }
  );

  // --- Health tools ---
  server.registerTool(
    "health_ls",
    {
      description: "List all health records",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(500).optional().describe("Limit number of entries (1-500, default 30)"),
        offset: z.number().int().min(0).max(100000).optional().describe("Offset for pagination"),
      }),
    },
    async ({ limit, offset }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      return toText(await getHealthRecords(env.DB, user, limit ?? 30, offset ?? 0));
    }
  );

  server.registerTool(
    "health_create",
    {
      description: "Create a new health record",
      inputSchema: z.object({
        sys: z.number().describe("Systolic pressure"),
        dia: z.number().describe("Diastolic pressure"),
        hr: z.number().describe("Heart rate"),
        weight: z.number().optional().describe("Weight (kg)"),
        date: z.string().optional().describe("Measurement time as an ISO 8601 timestamp (e.g. 2026-12-12T05:51:57+08:00); a naive datetime or YYYY-MM-DD is read in your timezone. Omit for the current time."),
      }),
    },
    async ({ sys, dia, hr, weight, date }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      await createHealthRecord(env.DB, user, {
        sys: Number(sys),
        dia: Number(dia),
        hr: Number(hr),
        weight: weight !== undefined ? Number(weight) : undefined,
        date: resolveHealthRecordDate(date, user.timezone),
      });
      return toText({ ok: true, message: "Health record created successfully!" });
    }
  );

  server.registerTool(
    "health_update",
    {
      description:
        "Update a health record. `sys`, `dia`, `hr` are required; omitted `weight`/`date` keep their existing values (they are NOT cleared or reset to today).",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Health record ID"),
        sys: z.number().describe("Systolic pressure"),
        dia: z.number().describe("Diastolic pressure"),
        hr: z.number().describe("Heart rate"),
        weight: z.number().optional().describe("Weight (kg; omit to keep the existing value)"),
        date: z.string().optional().describe("Measurement time as an ISO 8601 timestamp; a naive datetime or YYYY-MM-DD is read in your timezone. Omit to keep the existing date."),
      }),
    },
    async ({ id, sys, dia, hr, weight, date }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      const existing = await getHealthById(env.DB, user, id);
      if (!existing) throw new Error(`Health record ${id} not found.`);
      await updateHealthRecord(env.DB, id, user, {
        sys: Number(sys),
        dia: Number(dia),
        hr: Number(hr),
        weight: weight !== undefined ? Number(weight) : existing.weight,
        date: date === undefined ? existing.date : resolveHealthRecordDate(date, user.timezone),
      });
      return toText({ ok: true, message: `Health record ${id} updated successfully!` });
    }
  );

  server.registerTool(
    "health_delete",
    {
      description: "Delete a health record",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Health record ID"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      await deleteHealthRecord(env.DB, id, user);
      return toText({ ok: true, message: `Health record ${id} deleted successfully!` });
    }
  );

  // --- Vault tools ---
  server.registerTool(
    "vault_ls",
    {
      description: "List vault items with masked secrets",
      inputSchema: z.object({
        query: z.string().optional().describe("Filter by site keyword"),
        limit: z.number().int().min(1).max(500).optional().describe("Limit number of entries (1-500, default 20)"),
        offset: z.number().int().min(0).max(100000).optional().describe("Offset for pagination"),
      }),
    },
    async ({ query, limit, offset }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      return toText(await getVaultItems(env.DB, user, limit ?? 20, offset ?? 0, { query }));
    }
  );

  server.registerTool(
    "vault_get",
    {
      description:
        "Reveal ONE vault item's secret in plaintext by id (find ids with vault_ls). Prefer this over vault_export, which dumps every secret. Only call when the user asks to use that specific credential.",
      inputSchema: z.object({
        id: z.number().int().positive().describe("Vault item id from vault_ls"),
      }),
    },
    async ({ id }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      if (!env.VAULT_MASTER_KEY) throw new Error("Vault master key not configured");
      const item = await getVaultSecret(env.DB, user, id, env.VAULT_MASTER_KEY);
      if (!item.secret) throw new Error(`Vault item ${id} not found`);
      return toText(item);
    }
  );

  server.registerTool(
    "vault_create",
    {
      description: "Create a new vault item",
      inputSchema: z.object({
        site: z.string().describe("Website or service name"),
        username: z.string().describe("Username or account name"),
        secret: z.string().describe("Password or secret"),
      }),
    },
    async ({ site, username, secret }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      if (!env.VAULT_MASTER_KEY) throw new Error("Vault master key not configured");
      await createVaultItem(env.DB, user, { site, username, secret }, env.VAULT_MASTER_KEY);
      return toText({ ok: true, message: "Vault item created successfully!" });
    }
  );

  server.registerTool(
    "vault_export",
    {
      description:
        "DANGER: export EVERY vault item with its secret decrypted in plaintext. Requires confirm=true. Only call when the user explicitly asks to export all credentials.",
      inputSchema: z.object({
        confirm: z.boolean().describe("Must be true. Confirms exporting all vault secrets in plaintext."),
      }),
    },
    async ({ confirm }, ctx) => {
      const { user, env } = getAuthContext(ctx);
      if (!env.DB) throw new Error("Database not bound");
      if (confirm !== true) {
        throw new Error("Set confirm=true to export all vault secrets in plaintext.");
      }
      if (!env.VAULT_MASTER_KEY) throw new Error("Vault master key not configured");
      return toText(await exportVault(env.DB, user, env.VAULT_MASTER_KEY));
    }
  );

  return server;
}

export const mcpHandler = createMcpHandler(createMcpServer, {
  route: "/api/mcp",
  legacy: "stateless",
  onerror(err) {
    console.error("[MCP Error]", err);
  },
});
