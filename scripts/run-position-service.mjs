import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, chown, lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localPositionConfig, readPositionSigners } from "../web/lib/local-position-config.ts";
import { restingLimitsEnabled } from "../web/lib/position-network.ts";
import { localWallet, rpcOptions } from "../web/lib/wallet-chain.ts";
import { serverWalletRpc, verifiedServerGenesis } from "../web/lib/server-wallet-chain.ts";

const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const root = process.getuid?.() === 0;
if (mount && !process.env.ODDS_LOCAL_SETTLEMENT_DB) {
  if (!isAbsolute(mount)) throw new Error("Mount the Railway volume at an absolute path.");
  const data = join(mount, "odds");
  if (root) {
    await mkdir(data, { mode: 0o700, recursive: true });
    if (!(await lstat(data)).isDirectory()) throw new Error("The persistent Odds directory must be a directory.");
    // The Docker image's node user has UID and GID 1000.
    await chown(data, 1000, 1000);
    await chmod(data, 0o700);
  }
  process.env.ODDS_LOCAL_SETTLEMENT_DB = join(data, "settlements.sqlite");
}
if (root) {
  process.initgroups("node", "node");
  process.setgid("node");
  process.setuid("node");
}

let secretDirectory;
for (const [variable, fileVariable, name] of [
  ["ODDS_POSITION_SIGNERS_JSON", "ODDS_LOCAL_POSITION_SIGNERS_FILE", "position-signers.json"],
  ["ODDS_FAUCET_KEYPAIR_JSON", "ODDS_FAUCET_KEYPAIR_FILE", "faucet-keypair.json"],
]) {
  const value = process.env[variable];
  if (!value) continue;
  if (process.env[fileVariable]) throw new Error("Configure either " + variable + " or " + fileVariable + ".");
  try { JSON.parse(value); }
  catch { throw new Error(variable + " must contain valid JSON."); }
  secretDirectory ??= await mkdtemp(join(tmpdir(), "odds-keys-"));
  const path = join(secretDirectory, name);
  await writeFile(path, value, { flag: "wx", mode: 0o600 });
  delete process.env[variable];
  process.env[fileVariable] = path;
}

const config = localPositionConfig();
const origin = URL.parse(process.env.ODDS_POSITION_ORIGIN ?? "");
if (localWallet || !config?.settlementDb || !isAbsolute(config.settlementDb) || !isAbsolute(config.signers) ||
    origin?.protocol !== "https:" || origin.href !== origin.origin + "/" || origin.username || origin.password ||
    (process.env.ODDS_POSITION_SERVER_TOKEN?.length ?? 0) < 32 || process.env.ODDS_POSITION_SERVER_URL) {
  throw new Error("Configure the Devnet program, public origin, shared service token, and private persistent file paths.");
}
await access(dirname(config.settlementDb), constants.W_OK | constants.X_OK);
process.env.ODDS_ACCOUNT_DB ??= join(dirname(config.settlementDb), "accounts.sqlite");
await verifiedServerGenesis();
const [{ value }, signers] = await Promise.all([
  serverWalletRpc.getAccountInfo(config.program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions()),
  readPositionSigners(config.signers, ["maker", "protector", "oracle"]),
]);
if (!value?.executable) throw new Error("Deploy the configured Odds program on Devnet before starting the service.");
if (new Set(signers.map(({ address }) => address)).size !== signers.length) throw new Error("Configure distinct maker, protector and oracle keys.");
const balances = await Promise.all(signers.map(({ address }) => serverWalletRpc.getBalance(address, { commitment: "confirmed" }).send(rpcOptions())));
if (balances.some(({ value }) => value === 0n)) throw new Error("Fund all three Devnet signer accounts before starting the service.");

const cwd = fileURLToPath(new URL("../web/", import.meta.url));
const port = process.env.PORT ?? "8080";
const children = new Set();
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}

function start(command, args) {
  const child = spawn(process.execPath, args, { cwd, stdio: "inherit" });
  children.add(child);
  child.once("error", () => { console.error(command + " could not start."); stop(1); });
  child.once("close", () => {
    children.delete(child);
    if (!stopping) { console.error(command + " exited. Restarting the service is required."); stop(1); }
  });
}

process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));
start("Position API", ["node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", port]);
start("Settlement worker", ["--disable-warning=ExperimentalWarning", "../scripts/settle-local-positions.mjs"]);
start("Thesis worker", ["--disable-warning=ExperimentalWarning", "../scripts/watch-local-theses.mjs"]);
if (restingLimitsEnabled) start("Resting limits worker", ["--disable-warning=ExperimentalWarning", "../scripts/watch-resting-limits.mjs"]);
if (process.env.ODDS_COMMUNITY_REFUND_KEEPER === "1") start("Community refund keeper", ["../scripts/refund-community-markets.mjs"]);
