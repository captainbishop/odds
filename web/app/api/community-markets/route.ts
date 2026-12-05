import { getBase64Encoder, isAddress } from "@solana/kit";
import { communityProgram, decodeCommunityMarket } from "../../../lib/community-market";
import { readCommunityMarket } from "../../../lib/community-market-chain";
import { serverWalletRpc } from "../../../lib/server-wallet-chain";
import { rpcOptions } from "../../../lib/wallet-chain";

export async function GET(request: Request) {
  const market = new URL(request.url).searchParams.get("market");
  if (market !== null && !isAddress(market)) return Response.json({ error: "Invalid market address." }, { status: 400 });
  try {
    if (market !== null) {
      const result = await readCommunityMarket(market, serverWalletRpc);
      return result ? Response.json(result, { headers: { "Cache-Control": "no-store" } })
        : Response.json({ error: "Market not found." }, { status: 404 });
    }
    const accounts = await serverWalletRpc.getProgramAccounts(communityProgram, {
      commitment: "confirmed", encoding: "base64", withContext: false,
    }).send(rpcOptions());
    const base64 = getBase64Encoder();
    const markets = (await Promise.all(accounts.map(({ pubkey, account }) =>
      decodeCommunityMarket(pubkey, new Uint8Array(base64.encode(account.data[0])))))).filter(item => item !== null);
    markets.sort((a, b) => a.closes - b.closes);
    return Response.json({ markets }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=10" } });
  } catch {
    return Response.json({ error: "Community markets are temporarily unavailable." }, { status: 503 });
  }
}
