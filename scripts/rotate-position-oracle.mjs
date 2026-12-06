import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { ORACLE_ROTATION_SIZE, ORACLE_ROTATION_WINDOW, POSITION_SIZE, rotatePositionOracleInstruction } from "../web/lib/position-protocol.ts";
import { positionProgram } from "../web/lib/position-network.ts";
import { readOracleRotationVault } from "../web/lib/position-vault.ts";
import { serverBroadcastTransfer, serverWalletRpc as rpc, verifiedServerGenesis } from "../web/lib/server-wallet-chain.ts";
import { rpcOptions, walletScope } from "../web/lib/wallet-chain.ts";

const {
  appendTransactionMessageInstruction, assertIsFullySignedTransaction, compileTransaction, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64Decoder, getBase64EncodedWireTransaction, getBase64Encoder, getPublicKeyFromAddress, getSignatureFromTransaction, getTransactionDecoder,
  isAddress, isBlockhash, partiallySignTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, verifySignature,
} = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");

const commitment = "confirmed";
const usage = `Usage
  node scripts/rotate-position-oracle.mjs prepare <vault> <replacement> <intent-file>
  node scripts/rotate-position-oracle.mjs review <intent-file>
  node scripts/rotate-position-oracle.mjs sign <intent-file> <keypair-file> <output-file>
  node scripts/rotate-position-oracle.mjs send <signed-file> --confirm <vault>

Use the configured Localnet or Devnet position program. Each signing party reviews the same
transaction, signs with its own keypair file, and passes the new output to the next party.`;

class RotationError extends Error {}

async function deployedNetwork() {
  if (!positionProgram) throw new RotationError("Configure the position program for the selected test network.");
  const [genesis, deployment] = await Promise.all([
    verifiedServerGenesis(),
    rpc.getAccountInfo(positionProgram, { commitment, encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send(rpcOptions()),
  ]);
  if (!deployment.value?.executable) throw new RotationError("The configured position program is unavailable.");
  return genesis;
}

async function readVault(vault) {
  const { context, value } = await rpc.getAccountInfo(vault, { commitment, encoding: "base64" }).send(rpcOptions());
  if (!value) throw new RotationError("The position vault was not found on the selected network.");
  const position = await readOracleRotationVault(positionProgram, vault, value).catch(() => null);
  if (!position) throw new RotationError("The vault is not a verified open event position.");
  return { position, slot: context.slot, lamports: value.lamports };
}

async function rotationTransaction(intent, position) {
  if (position.oracle !== intent.currentOracle || position.oracleRevision !== BigInt(intent.revision)) {
    throw new RotationError("The vault's active oracle or rotation revision changed. Prepare a new intent.");
  }
  if (position.oracle === intent.replacement) throw new RotationError("Choose a different replacement oracle.");
  const instruction = await rotatePositionOracleInstruction(position.terms, intent.vault, intent.replacement,
    position.oracleRevision, intent.validAfter, intent.validUntil).catch(() => null);
  if (!instruction) throw new RotationError("The requested oracle rotation is invalid for this position.");
  const message = createTransactionMessage({ version: 0 });
  return compileTransaction(appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash({
    blockhash: intent.blockhash, lastValidBlockHeight: BigInt(intent.lastValidBlockHeight),
  }, setTransactionMessageFeePayer(position.terms.trader, message))));
}

async function readIntent(path) {
  const intent = await readFile(path, "utf8").then(JSON.parse).catch(() => null);
  if (intent?.version !== 1 || ![intent.genesis, intent.program, intent.vault, intent.currentOracle, intent.replacement]
    .every(value => typeof value === "string" && isAddress(value)) || typeof intent.blockhash !== "string" || !isBlockhash(intent.blockhash) ||
    ![intent.revision, intent.lastValidBlockHeight].every(value => typeof value === "string" && /^\d{1,20}$/.test(value)) ||
    !Number.isSafeInteger(intent.validAfter) || !Number.isSafeInteger(intent.validUntil) || typeof intent.wire !== "string" || intent.wire.length > 2_000) {
    throw new RotationError("Could not read a valid oracle rotation intent.");
  }
  return intent;
}

async function review(intent) {
  const genesis = await deployedNetwork();
  if (genesis !== intent.genesis || positionProgram !== intent.program) throw new RotationError("The intent belongs to another deployment.");
  const { position, slot, lamports } = await readVault(intent.vault);
  const canonical = await rotationTransaction(intent, position);
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(intent.wire));
  if (!Buffer.from(transaction.messageBytes).equals(canonical.messageBytes)) {
    throw new RotationError("The transaction does not match the reviewed oracle rotation.");
  }
  const signatures = Object.entries(transaction.signatures);
  await Promise.all(signatures.map(async ([address, signature]) => {
    if (signature && !await verifySignature(await getPublicKeyFromAddress(address), signature, transaction.messageBytes)) {
      throw new RotationError("An existing signature does not match the reviewed transaction.");
    }
  }));
  const [chainTime, height, { value: fee }, rent] = await Promise.all([
    rpc.getBlockTime(slot).send(rpcOptions()),
    rpc.getBlockHeight({ commitment }).send(rpcOptions()),
    rpc.getFeeForMessage(getBase64Decoder().decode(transaction.messageBytes), { commitment }).send(rpcOptions()),
    position.oracleRevision === 0n ? rpc.getMinimumBalanceForRentExemption(POSITION_SIZE + ORACLE_ROTATION_SIZE, { commitment }).send(rpcOptions()) : 0n,
  ]);
  if (chainTime === null || chainTime < intent.validAfter || chainTime > intent.validUntil ||
      height > BigInt(intent.lastValidBlockHeight) || fee === null) {
    throw new RotationError("The rotation is outside its signed chain time or the blockhash expired. Prepare a fresh intent.");
  }
  const missingRent = position.collateral + rent - lamports;
  const rentTopUp = missingRent > 0n ? missingRent : 0n;
  const { trader, maker, protector } = position.terms;
  console.log(JSON.stringify({ status: "reviewed", network: walletScope, genesis, program: intent.program, vault: intent.vault,
    currentOracle: intent.currentOracle, replacement: intent.replacement, revision: intent.revision,
    validAfter: intent.validAfter, validUntil: intent.validUntil, lastValidBlockHeight: intent.lastValidBlockHeight,
    collateralLamports: position.collateral.toString(), traderRentTopUpLamports: rentTopUp.toString(), traderNetworkFeeLamports: fee.toString(),
    requiredSigners: { trader, maker, protector, replacement: intent.replacement }, signedBy: signatures.filter(([, signature]) => signature).map(([address]) => address),
  }, null, 2));
  return transaction;
}

function save(path, intent, transaction) {
  return writeFile(path, JSON.stringify({ ...intent, wire: getBase64EncodedWireTransaction(transaction) }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
}

async function prepare(vault, replacement, path) {
  if (!isAddress(vault) || !isAddress(replacement)) throw new RotationError("Supply valid vault and replacement oracle addresses.");
  const genesis = await deployedNetwork();
  const [{ position }, latest] = await Promise.all([readVault(vault), rpc.getLatestBlockhash({ commitment }).send(rpcOptions())]);
  const validAfter = Number(await rpc.getBlockTime(latest.context.slot).send(rpcOptions()));
  if (!Number.isSafeInteger(validAfter) || validAfter <= 0) throw new RotationError("Solana has not reported its clock yet.");
  const intent = { version: 1, genesis, program: positionProgram, vault, currentOracle: position.oracle, replacement,
    revision: position.oracleRevision.toString(), validAfter, validUntil: validAfter + ORACLE_ROTATION_WINDOW,
    blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight.toString() };
  const transaction = await rotationTransaction(intent, position);
  await review({ ...intent, wire: getBase64EncodedWireTransaction(transaction) });
  await save(path, intent, transaction);
}

async function sign(path, keypairPath, outputPath) {
  const intent = await readIntent(path);
  const transaction = await review(intent);
  const bytes = await readFile(keypairPath, "utf8").then(JSON.parse).catch(() => null);
  if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new RotationError("Supply the path to a valid local Solana keypair file.");
  }
  const signer = await createKeyPairSignerFromBytes(Uint8Array.from(bytes)).catch(() => null);
  if (!signer || !Object.hasOwn(transaction.signatures, signer.address) || transaction.signatures[signer.address]) {
    throw new RotationError("This keypair is not a remaining required signer for the reviewed rotation.");
  }
  await save(outputPath, intent, await partiallySignTransaction([signer.keyPair], transaction));
  console.log(JSON.stringify({ status: "signed", signer: signer.address, vault: intent.vault }));
}

async function send(path, vault) {
  const intent = await readIntent(path);
  if (vault !== intent.vault) throw new RotationError("Confirm the vault address recorded in the intent.");
  const transaction = await review(intent);
  try { assertIsFullySignedTransaction(transaction); }
  catch { throw new RotationError("The trader, maker, protector, and replacement oracle must sign before submission."); }
  const signature = getSignatureFromTransaction(transaction);
  try { await serverBroadcastTransfer(getBase64EncodedWireTransaction(transaction), signature); }
  catch { throw new RotationError("Solana did not confirm submission. Check signature " + signature + " before retrying."); }
  console.log(JSON.stringify({ status: "submitted", signature, vault }));
}

const [command, ...args] = process.argv.slice(2);
try {
  if (!command || command === "--help") console.log(usage);
  else if (command === "prepare" && args.length === 3) await prepare(...args);
  else if (command === "review" && args.length === 1) await review(await readIntent(args[0]));
  else if (command === "sign" && args.length === 3) await sign(...args);
  else if (command === "send" && args.length === 3 && args[1] === "--confirm") await send(args[0], args[2]);
  else throw new RotationError(usage);
} catch (error) {
  console.error(error instanceof RotationError ? error.message : "Could not verify the rotation with Solana or read its files.");
  process.exitCode = 1;
}
