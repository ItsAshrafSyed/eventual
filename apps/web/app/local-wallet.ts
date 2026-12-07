"use client";

import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { getAddressDecoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import type { PublicOwnerOperation } from "../../server/src/owner-operations";

type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
const chain = "solana:localnet" as const;
const messageFeature = "solana:signMessage" as const;
const transactionFeature = "solana:signTransaction" as const;
const approved = new Set<string>();
export const demoWalletName = 'Eventual demo wallet';
let registration: Promise<void> | undefined;

function encode(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)); }

export function approveLocalDemoTransaction(operation: PublicOwnerOperation) {
  if (operation.cluster !== chain || !operation.signingEnabled || operation.status !== "PREPARED" || !operation.unsignedTransaction) throw new Error("Only a prepared local native transaction can be approved.");
  approved.add(operation.unsignedTransaction);
}

/** Register only after the app verifies its explicitly isolated local native simulation status. */
export function registerLocalDemoWallet(): Promise<void> {
  return registration ??= (async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
    const account = { address: getAddressDecoder().decode(publicKey), publicKey, chains: [chain], features: [messageFeature, transactionFeature], label: "Disposable demo owner" };
    let connected = false;
    const signMessage: SolanaSignMessageFeature[typeof messageFeature] = { version: "1.0.0", async signMessage(...inputs) {
      return Promise.all(inputs.map(async input => {
        if (!connected || input.account.address !== account.address) throw new Error("Connect the demo wallet first.");
        const signedMessage = new Uint8Array(input.message);
        const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, signedMessage));
        return { signedMessage, signature };
      }));
    } };
    const signTransaction: SolanaSignTransactionFeature[typeof transactionFeature] = { version: "1.0.0", supportedTransactionVersions: [0], async signTransaction(...inputs) {
      return Promise.all(inputs.map(async input => {
        if (!connected || input.account.address !== account.address || input.chain !== chain) throw new Error("This disposable wallet only signs approved localnet transactions.");
        const bytes = new Uint8Array(input.transaction);
        const approval = encode(bytes);
        if (!approved.has(approval)) throw new Error("Review this local native transaction before signing.");
        const transaction = getTransactionDecoder().decode(bytes);
        if (bytes[0] !== 1 || bytes.length !== transaction.messageBytes.length + 65 || Object.keys(transaction.signatures).length !== 1 || transaction.signatures[account.address] !== null || getCompiledTransactionMessageDecoder().decode(transaction.messageBytes).version !== 0) throw new Error("Expected one unsigned v0 owner transaction.");
        approved.delete(approval);
        const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, new Uint8Array(transaction.messageBytes)));
        bytes.set(signature, 1);
        return { signedTransaction: bytes };
      }));
    } };
    const wallet: Wallet = {
      version: "1.0.0", name: demoWalletName, icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTQiIGZpbGw9IiMwYjI1MjkiLz48cGF0aCBkPSJNMTQgMTloMzZ2N0gyMnY1aDIzdjdIMjJ2NmgydjdoLTh6IiBmaWxsPSIjOGFmMmM1Ii8+PC9zdmc+",
      chains: [chain], get accounts() { return connected ? [account] : []; }, features: {
        "standard:connect": { version: "1.0.0", async connect() { connected = true; return { accounts: [account] }; } },
        "standard:disconnect": { version: "1.0.0", async disconnect() { connected = false; approved.clear(); } },
        [messageFeature]: signMessage, [transactionFeature]: signTransaction,
      },
    };
    getWallets().register(wallet);
  })();
}
