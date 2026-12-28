"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { KeyRound } from "lucide-react";
import { InlineAlert } from "@/components/inline-alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Wordmark } from "@/components/wordmark";
import { getApiBaseUrl, getAuthToken } from "@/lib/api";
import { storageWorks, writeStorage } from "@/lib/browser-storage";

const STORAGE_BLOCKED =
  "Your browser blocks storage for this site, so the login cannot be kept. Allow site data for this address and try again.";

export default function LoginPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // If a token is already present and valid, go home.
  useEffect(() => {
    const existing = getAuthToken();
    if (!existing) return;

    const url = `${getApiBaseUrl()}/auth/whoami`;
    fetch(url, { headers: { Authorization: `Bearer ${existing}` } })
      .then((res) => {
        if (res.ok) router.replace("/dashboard");
      })
      .catch(() => {});
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const raw = token.trim();
    if (!raw) {
      setError("Please paste your access token or bootstrap code");
      return;
    }
    // Before the exchange below: a bootstrap code works only once.
    if (!storageWorks()) {
      setError(STORAGE_BLOCKED);
      return;
    }
    setSubmitting(true);
    try {
      let accessToken = raw;

      // Bootstrap code: exchange nc_boot_... for a real access token
      if (raw.startsWith("nc_boot_")) {
        const res = await fetch(`${getApiBaseUrl()}/setup/exchange`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: raw, name: "admin" }),
        });
        const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string; message?: string };
        if (!res.ok || !body.token) {
          setError(body.message ?? body.error ?? "Bootstrap code is invalid or already used");
          setSubmitting(false);
          return;
        }
        accessToken = body.token;
      }

      const verify = await fetch(`${getApiBaseUrl()}/auth/whoami`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!verify.ok) {
        const body = (await verify.json().catch(() => ({}))) as { error?: string; message?: string };
        setError(body.message ?? body.error ?? "Token is invalid or revoked");
        setSubmitting(false);
        return;
      }
      if (!writeStorage("novacortex_token", accessToken)) {
        setError(STORAGE_BLOCKED);
        setSubmitting(false);
        return;
      }
      router.replace("/dashboard");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 p-4">
      <Wordmark size="lg" />
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <h1 className="text-xl font-semibold tracking-tight">Log in</h1>
          <CardDescription>Paste your access token to continue</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="token">Access Token</Label>
              <div className="relative">
                <KeyRound
                  aria-hidden
                  className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  id="token"
                  type="password"
                  placeholder="nc_pat_... or nc_boot_..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="pl-9 font-mono"
                  aria-invalid={error !== null}
                  aria-describedby={error ? "login-error token-help" : "token-help"}
                  autoFocus
                />
              </div>
            </div>
            {error && (
              <InlineAlert variant="error" id="login-error">
                {error}
              </InlineAlert>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? "Verifying..." : "Log in"}
            </Button>
          </form>
          <div id="token-help" className="mt-6 space-y-2 text-sm text-muted-foreground">
            <p>
              Paste your <code className="rounded-sm bg-muted px-1">nc_pat_...</code> access token, or
              the <code className="rounded-sm bg-muted px-1">nc_boot_...</code> bootstrap code from the
              API logs — it will be exchanged automatically.
            </p>
            <p>
              On first start the server writes the admin token to{" "}
              <code className="rounded-sm bg-muted px-1">/data/admin-token</code>, the
              file <code className="rounded-sm bg-muted px-1">admin-token</code> in its data directory.
            </p>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
