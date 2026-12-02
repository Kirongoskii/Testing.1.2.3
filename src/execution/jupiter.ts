import {
  Connection,
  Keypair,
  VersionedTransaction,
} from "@solana/web3.js";

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";

export interface JupiterQuote {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  routePlan?: unknown[];
  [key: string]: unknown;
}

export interface JupiterSwapBuild {
  quote: JupiterQuote;
  /** Base64-encoded versioned transaction from Jupiter. */
  swapTransaction: string;
  lastValidBlockHeight?: number;
}

/**
 * Fetch a Jupiter ExactIn quote for arbitrary mint pair.
 * Buy path: WSOL → token. Sell path: token → WSOL.
 */
export async function fetchJupiterQuote(params: {
  inputMint: string;
  outputMint: string;
  amountRaw: bigint;
  slippageBps: number;
}): Promise<JupiterQuote> {
  const url = new URL(JUPITER_QUOTE_URL);
  url.searchParams.set("inputMint", params.inputMint);
  url.searchParams.set("outputMint", params.outputMint);
  url.searchParams.set("amount", params.amountRaw.toString());
  url.searchParams.set("slippageBps", String(Math.floor(params.slippageBps)));
  url.searchParams.set("restrictIntermediateTokens", "true");

  const res = await fetch(url);
  const body = (await res.json()) as JupiterQuote & {
    error?: string;
    message?: string;
  };
  if (!res.ok || body.error || !body.outAmount) {
    const detail =
      body.error ?? body.message ?? `HTTP ${res.status} from Jupiter quote`;
    throw new Error(`Jupiter quote failed: ${detail}`);
  }
  return body;
}

/** Build a signable swap transaction from a Jupiter quote. */
export async function fetchJupiterSwapTransaction(params: {
  quote: JupiterQuote;
  userPublicKey: string;
}): Promise<JupiterSwapBuild> {
  const res = await fetch(JUPITER_SWAP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quoteResponse: params.quote,
      userPublicKey: params.userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: {
        priorityLevelWithMaxLamports: {
          maxLamports: 100_000,
          priorityLevel: "high",
        },
      },
    }),
  });

  const body = (await res.json()) as {
    swapTransaction?: string;
    lastValidBlockHeight?: number;
    error?: string;
    simulationError?: unknown;
  };

  if (!res.ok || !body.swapTransaction) {
    const detail =
      body.error ??
      (body.simulationError
        ? JSON.stringify(body.simulationError)
        : `HTTP ${res.status}`);
    throw new Error(`Jupiter swap build failed: ${detail}`);
  }

  return {
    quote: params.quote,
    swapTransaction: body.swapTransaction,
    lastValidBlockHeight: body.lastValidBlockHeight,
  };
}

/** Sign a Jupiter versioned swap tx and return the serialized bytes. */
export function signJupiterSwapTransaction(
  swapTransactionBase64: string,
  payer: Keypair,
): {
  rawTransaction: Buffer;
  /** Signature of the first (fee-payer) signature slot after signing. */
} {
  const tx = VersionedTransaction.deserialize(
    Buffer.from(swapTransactionBase64, "base64"),
  );
  tx.sign([payer]);
  return { rawTransaction: Buffer.from(tx.serialize()) };
}

/**
 * Convenience: quote → build → sign. Caller sends via Connection.
 */
export async function buildSignedJupiterBuy(params: {
  connection: Connection;
  payer: Keypair;
  outputMint: string;
  amountLamports: bigint;
  slippageBps: number;
}): Promise<{
  rawTransaction: Buffer;
  quote: JupiterQuote;
  lastValidBlockHeight?: number;
}> {
  void params.connection; // reserved for future sim / CU estimation
  const quote = await fetchJupiterQuote({
    inputMint: WSOL_MINT,
    outputMint: params.outputMint,
    amountRaw: params.amountLamports,
    slippageBps: params.slippageBps,
  });
  const built = await fetchJupiterSwapTransaction({
    quote,
    userPublicKey: params.payer.publicKey.toBase58(),
  });
  const signed = signJupiterSwapTransaction(
    built.swapTransaction,
    params.payer,
  );
  return {
    rawTransaction: signed.rawTransaction,
    quote,
    lastValidBlockHeight: built.lastValidBlockHeight,
  };
}

/** Quote → build → sign a token → SOL sell via Jupiter. */
export async function buildSignedJupiterSell(params: {
  connection: Connection;
  payer: Keypair;
  inputMint: string;
  amountRaw: bigint;
  slippageBps: number;
}): Promise<{
  rawTransaction: Buffer;
  quote: JupiterQuote;
  lastValidBlockHeight?: number;
}> {
  void params.connection;
  const quote = await fetchJupiterQuote({
    inputMint: params.inputMint,
    outputMint: WSOL_MINT,
    amountRaw: params.amountRaw,
    slippageBps: params.slippageBps,
  });
  const built = await fetchJupiterSwapTransaction({
    quote,
    userPublicKey: params.payer.publicKey.toBase58(),
  });
  const signed = signJupiterSwapTransaction(
    built.swapTransaction,
    params.payer,
  );
  return {
    rawTransaction: signed.rawTransaction,
    quote,
    lastValidBlockHeight: built.lastValidBlockHeight,
  };
}
