
import { getBase64Decoder, getBase64Encoder, isAddress } from "@solana/kit";
import type { Base64EncodedBytes } from "@solana/kit";
import { decodeExchangeMarket, exchangeProgram } from "../../../lib/exchange-market";
import { readExchangeHolding, readExchangeMarket } from "../../../lib/exchange-market-chain";
import { serverWalletRpc, verifiedServerGenesis } from "../../../lib/server-wallet-chain";
import { rpcOptions } from "../../../lib/wallet-chain";

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: Request) {
  const program = exchangeProgram;
  if (!program) return Response.json({ error: "Community order books are unavailable." }, { ...noStore, status: 503 });
  const query = new URL(request.url).searchParams;
  const market = query.get("market");
  const owner = query.get("owner");
  if ((market !== null && !isAddress(market)) || (owner !== null && (!market || !isAddress(owner)))) {
    return Response.json({ error: "Invalid market or wallet address." }, { ...noStore, status: 400 });
  }
  try {
    await verifiedServerGenesis();
    if (market) {
      if (owner) return Response.json({ holding: await readExchangeHolding(market, owner, serverWalletRpc, program) }, noStore);
      const result = await readExchangeMarket(market, serverWalletRpc, program);
      return result ? Response.json(result, noStore) : Response.json({ error: "Market not found." }, { ...noStore, status: 404 });
    }
    const marker = getBase64Decoder().decode(new TextEncoder().encode("ODDSEX01")) as Base64EncodedBytes;
    const accounts = await serverWalletRpc.getProgramAccounts(program, {
      commitment: "confirmed", encoding: "base64", withContext: false,
      filters: [{ memcmp: { offset: 0n, bytes: marker, encoding: "base64" } }],
    }).send(rpcOptions());
    const base64 = getBase64Encoder();
    const markets = (await Promise.all(accounts.map(({ pubkey, account }) =>
      account.owner === program ? decodeExchangeMarket(program, pubkey, new Uint8Array(base64.encode(account.data[0]))) : null)))
      .filter(item => item !== null)
      .sort((a, b) => a.closes - b.closes);
    return Response.json({ markets }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=10" } });
  } catch {
    return Response.json({ error: "Community markets are temporarily unavailable." }, { ...noStore, status: 503 });
  }
}
