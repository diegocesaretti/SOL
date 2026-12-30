import assert from "node:assert/strict";
import test from "node:test";
import { pkceS256, signOpaqueToken, verifyOpaqueToken } from "./crypto.js";
import { handleOAuth, verifyAccessToken } from "./oauth.js";
import { enrollBridge, issuePairCode } from "./state.js";

async function mustHandle(request: Request): Promise<Response> {
  const response = await handleOAuth(request);
  assert.ok(response instanceof Response);
  return response;
}

test("OAuth DCR + PKCE + SOL pair code issues an instance-bound access token", async () => {
  const redirectUri = "https://chatgpt.com/aip/oauth/callback";
  const register = await mustHandle(new Request("http://127.0.0.1:8787/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "ChatGPT test",
      redirect_uris: [redirectUri],
    }),
  }));
  assert.equal(register.status, 201);
  const registration = await register.json() as { client_id?: string };
  assert.ok(registration.client_id);

  const enrolled = enrollBridge();
  const pairing = issuePairCode(enrolled.instanceId, ["read", "submit", "actions"]);
  const verifier = "test-verifier-01234567890123456789012345678901234567890123456789";
  const challenge = pkceS256(verifier);
  const authorize = new URLSearchParams({
    client_id: registration.client_id!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "sol.read sol.submit sol.actions",
    state: "state-test",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: "http://127.0.0.1:8787",
    pair_code: pairing.code,
  });
  const approved = await mustHandle(new Request("http://127.0.0.1:8787/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: authorize,
    redirect: "manual",
  }));
  assert.equal(approved.status, 302);
  const location = approved.headers.get("location");
  assert.ok(location);
  const code = new URL(location).searchParams.get("code");
  assert.ok(code);

  const token = await mustHandle(new Request("http://127.0.0.1:8787/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: registration.client_id!,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: "http://127.0.0.1:8787",
    }),
  }));
  assert.equal(token.status, 200);
  const body = await token.json() as { access_token?: string; scope?: string };
  assert.ok(body.access_token);
  assert.equal(body.scope, "sol.read sol.submit sol.actions");

  const access = verifyAccessToken(`Bearer ${body.access_token}`);
  assert.equal(access?.instanceId, enrolled.instanceId);
  assert.deepEqual(access?.scopes, ["sol.read", "sol.submit", "sol.actions"]);
});


test("signed legacy DCR registration survives expiry but still requires pairing, PKCE and valid tokens", async () => {
  const now = Math.floor(Date.now() / 1000);
  const origin = "http://127.0.0.1:8787";
  const redirectUri = "https://chatgpt.com/aip/oauth/callback";
  const legacy = signOpaqueToken({ typ: "oauth_client", iat: now - 100 * 86400, exp: now - 86400, redirectUris: [redirectUri] });
  const clientId = "sol_client_" + legacy;
  const verifier = "legacy-verifier-0123456789012345678901234567890123456789";
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code",
    scope: "sol.read", code_challenge: pkceS256(verifier), code_challenge_method: "S256", resource: origin,
  });
  const get = (p: URLSearchParams) => mustHandle(new Request(origin + "/oauth/authorize?" + p));
  assert.equal((await get(params)).status, 200);
  const tampered = new URLSearchParams(params);
  tampered.set("client_id", clientId.slice(0, -1) + (clientId.endsWith("A") ? "B" : "A"));
  assert.equal((await get(tampered)).status, 400);
  const wrongRedirect = new URLSearchParams(params);
  wrongRedirect.set("redirect_uri", "https://example.com/invalid");
  assert.equal((await get(wrongRedirect)).status, 400);
  const post = (path: string, body: URLSearchParams) => mustHandle(new Request(origin + path, { method: "POST", body }));
  assert.equal((await post("/oauth/authorize", params)).status, 200);
  const enrolled = enrollBridge();
  params.set("pair_code", issuePairCode(enrolled.instanceId, ["read"]).code);
  const approved = await post("/oauth/authorize", params);
  assert.equal(approved.status, 302);
  const code = new URL(approved.headers.get("location")!).searchParams.get("code")!;
  const tokenParams = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, redirect_uri: redirectUri, resource: origin, code, code_verifier: "wrong" });
  assert.equal((await post("/oauth/token", tokenParams)).status, 400);
  tokenParams.set("code_verifier", verifier);
  const issued = await post("/oauth/token", tokenParams);
  assert.equal(issued.status, 200);
  const tokens = await issued.json() as { access_token: string; refresh_token: string };
  assert.equal(verifyAccessToken("Bearer " + tokens.access_token)?.instanceId, enrolled.instanceId);
  const refreshParams = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token });
  assert.equal((await post("/oauth/token", refreshParams)).status, 200);
  const refresh = verifyOpaqueToken(tokens.refresh_token, "refresh_token")!;
  refreshParams.set("refresh_token", signOpaqueToken({ ...refresh, exp: now - 1 }));
  assert.equal((await post("/oauth/token", refreshParams)).status, 400);
  const access = verifyOpaqueToken(tokens.access_token, "access_token")!;
  assert.equal(verifyAccessToken("Bearer " + signOpaqueToken({ ...access, exp: now - 1 })), null);
});

test("new DCR identifiers contain no hidden registration expiry", async () => {
  const response = await mustHandle(new Request("http://127.0.0.1:8787/oauth/register", {
    method: "POST", body: JSON.stringify({ redirect_uris: ["https://chatgpt.com/aip/oauth/callback"] }),
  }));
  assert.equal(response.status, 201);
  const registration = await response.json() as { client_id: string };
  const token = registration.client_id.slice("sol_client_".length);
  const metadata = verifyOpaqueToken(token, "oauth_client");
  assert.ok(metadata);
  assert.equal(metadata.exp, undefined);
});
