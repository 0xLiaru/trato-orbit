// Completes a cross-chain deposit on Stellar: once Circle has attested a burn, calls
// CctpForwarder.mint_and_forward so the USDC is minted and handed to the deal's escrow.
//
// Anyone may call mint_and_forward; this route only pays the Stellar fee so the payer needs
// no Stellar account. It relays a message only when the USDC is going to the escrow of a
// Trato deal, and it is idempotent: a message that was already minted is reported, not resent.

import { Contract, Keypair, StrKey, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { NETWORK } from "@/lib/config";
import { STELLAR_CCTP, STELLAR_DOMAIN, chainByDomain, fetchAttestation, parseMessage } from "@/lib/cctp";
import { describeError, listDeals } from "@/lib/trato";

function failed(message: string, status: number) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

function relayer(): Keypair | null {
  const secret = process.env.CCTP_RELAYER_SECRET?.trim();
  if (!secret) return null;
  try {
    return Keypair.fromSecret(secret);
  } catch {
    return null;
  }
}

const server = () => new rpc.Server(NETWORK.rpcUrl);
const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex.replace(/^0x/, ""), "hex"));

async function simulate(source: string, op: xdr.Operation) {
  const s = server();
  const tx = new TransactionBuilder(await s.getAccount(source), { fee: "1000000", networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(60)
    .build();
  return { s, tx, sim: await s.simulateTransaction(tx) };
}

async function nonceUsed(source: string, nonce: Buffer): Promise<boolean> {
  const op = new Contract(STELLAR_CCTP.messageTransmitter).call("is_nonce_used", xdr.ScVal.scvBytes(nonce));
  const { sim } = await simulate(source, op);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result ? scValToNative(sim.result.retval) === true : false;
}

/** Whether this server relays deposits, and from which account. */
export async function GET() {
  const kp = relayer();
  return Response.json({ enabled: !!kp, relayer: kp?.publicKey() ?? null }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const kp = relayer();
  if (!kp) return failed("Cross-chain deposits are not configured: CCTP_RELAYER_SECRET is missing on the server.", 503);

  let sourceDomain: number, txHash: string;
  try {
    const body = (await request.json()) as { sourceDomain?: unknown; txHash?: unknown };
    sourceDomain = Number(body.sourceDomain);
    txHash = String(body.txHash ?? "");
  } catch {
    return failed("Send { sourceDomain, txHash } as JSON.", 400);
  }
  if (!chainByDomain(sourceDomain)) return failed(`Domain ${sourceDomain} is not a supported source chain.`, 400);
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return failed("txHash must be a 0x-prefixed 32-byte hash.", 400);

  let attested: Awaited<ReturnType<typeof fetchAttestation>>;
  try {
    attested = await fetchAttestation(sourceDomain, txHash);
  } catch (e) {
    return failed(describeError(e), 502);
  }
  if (!attested) return Response.json({ status: "pending" }, { headers: { "Cache-Control": "no-store" } });

  const msg = parseMessage(attested.message);
  const forwarder = Buffer.from(StrKey.decodeContract(STELLAR_CCTP.forwarder));
  if (msg.destinationDomain !== STELLAR_DOMAIN) return failed("This burn is not addressed to Stellar.", 422);
  if (!msg.mintRecipient.equals(forwarder) || !msg.destinationCaller.equals(forwarder))
    return failed("This burn does not go through CctpForwarder, so it cannot be relayed here.", 422);

  const escrow = msg.forwardRecipient;
  const deal = escrow ? (await listDeals(500)).find((d) => d.escrow === escrow) : undefined;
  if (!deal) return failed("This burn does not pay the escrow of a Trato deal.", 422);

  const minted = msg.amount - msg.feeExecuted;
  const result = { dealId: deal.id.toString(), escrow, sourceDomain, amount: Number(minted) / 1e6 };

  try {
    if (await nonceUsed(kp.publicKey(), msg.nonce)) return Response.json({ status: "minted", ...result, already: true });

    const op = new Contract(STELLAR_CCTP.forwarder).call("mint_and_forward", bytes(attested.message), bytes(attested.attestation));
    const { s, tx, sim } = await simulate(kp.publicKey(), op);
    if (rpc.Api.isSimulationError(sim)) {
      // Lost a race with another relayer: the deposit went through all the same.
      if (await nonceUsed(kp.publicKey(), msg.nonce)) return Response.json({ status: "minted", ...result, already: true });
      return failed(`mint_and_forward was rejected: ${describeError(new Error(sim.error))}`, 502);
    }
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(kp);
    const sent = await s.sendTransaction(prepared);
    if (sent.status === "ERROR") return failed("Stellar rejected the mint transaction.", 502);
    const done = await s.pollTransaction(sent.hash, { attempts: 30 });
    // Not seen yet (or dropped): report pending; the next poll checks the nonce and, if the
    // mint never landed, sends it again. A minted message can never be minted twice.
    if (done.status === "NOT_FOUND") return Response.json({ status: "pending" }, { headers: { "Cache-Control": "no-store" } });
    if (done.status !== "SUCCESS") return failed(`The mint transaction ended as ${done.status}.`, 502);
    return Response.json({ status: "minted", ...result, hash: sent.hash });
  } catch (e) {
    return failed(describeError(e), 502);
  }
}
