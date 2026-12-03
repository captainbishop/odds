import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { localPositionConfig, readPositionSigners } from "../web/lib/local-position-config.ts";
import { localWallet, rpcOptions } from "../web/lib/wallet-chain.ts";
import { serverWalletRpc, verifiedServerGenesis } from "../web/lib/server-wallet-chain.ts";

const config = localPositionConfig();
const origin = new URL(process.env.ODDS_POSITION_ORIGIN ?? "");
if (localWallet || !config?.settlementDb || !isAbsolute(config.settlementDb) || !isAbsolute(config.signers) ||
    origin.protocol !== "https:" || origin.href !== origin.origin + "/" || origin.username || origin.password ||
    (process.env.ODDS_POSITION_SERVER_TOKEN?.length ?? 0) < 32 || process.env.ODDS_POSITION_SERVER_URL) {
  throw new Error("Configure the Devnet program, public origin, shared service token, and private persistent file paths.");
}
await access(dirname(config.settlementDb));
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
