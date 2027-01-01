import type { EncryptedVaultRecord } from "./localDb";

const API = "http://127.0.0.1:8765";

export const isSqliteVaultEnabled = () => import.meta.env.VITE_HABITFLOW_SQLITE === "1";

const request = async (path: string, init?: RequestInit): Promise<Response> => {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    });
  } catch (error) {
    throw new Error("HabitFlow SQLite service is not running. Start it from Termux and reload HabitFlow.");
  }
  return response;
};

export const readSqliteVaultRecord = async (): Promise<EncryptedVaultRecord | null> => {
  const response = await request("/v1/vault");
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`SQLite vault read failed (HTTP ${response.status}).`);
  const body = await response.json() as { record?: EncryptedVaultRecord };
  if (!body.record) throw new Error("SQLite service returned an invalid vault record.");
  return body.record;
};

export const writeSqliteVaultRecord = async (
  record: EncryptedVaultRecord,
  expectedRevision: number | null,
): Promise<boolean> => {
  const response = await request("/v1/vault", {
    method: "PUT",
    body: JSON.stringify({ expected_revision: expectedRevision, record }),
  });
  if (response.status === 409) return false;
  if (!response.ok) throw new Error(`SQLite vault write failed (HTTP ${response.status}).`);
  return true;
};
