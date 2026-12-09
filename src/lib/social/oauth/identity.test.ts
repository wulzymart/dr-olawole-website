import { afterEach, expect, it, vi } from "vitest";
import { fetchAccountIdentity } from "./identity";

vi.mock("server-only", () => ({}));

const TOKEN = "access-secret";

function stubFetch(body: unknown, status = 200) {
  const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchFn);
  return fetchFn;
}

/** Every call must carry the token in the header, never in the URL. */
function expectBearer(fetchFn: ReturnType<typeof stubFetch>, url: string) {
  const [calledUrl, init] = fetchFn.mock.calls[0];
  expect(calledUrl).toBe(url);
  expect(String(calledUrl)).not.toContain(TOKEN);
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reads the X account", async () => {
  const fetchFn = stubFetch({
    data: { id: "u1", name: "Ada", username: "ada", profile_image_url: "https://img.example/ada.png" },
  });
  await expect(fetchAccountIdentity("x", TOKEN)).resolves.toEqual({
    externalId: "u1", displayName: "Ada", username: "ada", avatarUrl: "https://img.example/ada.png",
  });
  expectBearer(fetchFn, "https://api.x.com/2/users/me?user.fields=profile_image_url");
});

it("reads the YouTube channel", async () => {
  const fetchFn = stubFetch({
    items: [{
      id: "yt-1",
      snippet: { title: "My channel", customUrl: "@mychannel", thumbnails: { default: { url: "https://img.example/yt.png" } } },
    }],
  });
  await expect(fetchAccountIdentity("youtube", TOKEN)).resolves.toEqual({
    externalId: "yt-1", displayName: "My channel", username: "@mychannel", avatarUrl: "https://img.example/yt.png",
  });
  expectBearer(fetchFn, "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true");
});

it("reads the first Facebook page and its Page token", async () => {
  const fetchFn = stubFetch({
    data: [{
      id: "page-1",
      name: "My page",
      username: "mypage",
      access_token: "page-token",
      picture: { data: { url: "https://img.example/p.png" } },
    }],
  });
  await expect(fetchAccountIdentity("facebook", TOKEN)).resolves.toEqual({
    externalId: "page-1",
    displayName: "My page",
    username: "mypage",
    avatarUrl: "https://img.example/p.png",
    accessToken: "page-token",
  });
  expectBearer(fetchFn, "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,username,picture{url},access_token");
});

it("reads the Instagram business account and the Page token that publishes it", async () => {
  const fetchFn = stubFetch({
    data: [{
      id: "page-1",
      access_token: "page-token",
      instagram_business_account: { id: "ig-1", username: "studio", profile_picture_url: "https://img.example/ig.png" },
    }],
  });
  await expect(fetchAccountIdentity("instagram", TOKEN)).resolves.toEqual({
    externalId: "ig-1",
    displayName: "studio",
    username: "studio",
    avatarUrl: "https://img.example/ig.png",
    accessToken: "page-token",
  });
  expectBearer(
    fetchFn,
    "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username,profile_picture_url},access_token",
  );
});

it("reads the Threads account", async () => {
  const fetchFn = stubFetch({ id: "th-1", username: "studio", threads_profile_picture_url: "https://img.example/th.png" });
  await expect(fetchAccountIdentity("threads", TOKEN)).resolves.toEqual({
    externalId: "th-1", displayName: "studio", username: "studio", avatarUrl: "https://img.example/th.png",
  });
  expectBearer(fetchFn, "https://graph.threads.net/v1.0/me?fields=id,username,threads_profile_picture_url");
});

it("reads the LinkedIn member", async () => {
  const fetchFn = stubFetch({ sub: "li-1", name: "Ada Lovelace", picture: "https://img.example/li.png" });
  await expect(fetchAccountIdentity("linkedin", TOKEN)).resolves.toEqual({
    externalId: "li-1", displayName: "Ada Lovelace", username: null, avatarUrl: "https://img.example/li.png",
  });
  expectBearer(fetchFn, "https://api.linkedin.com/v2/userinfo");
});

it("reads the TikTok account", async () => {
  const fetchFn = stubFetch({
    data: { user: { open_id: "tt-1", display_name: "Studio", username: "studio", avatar_url: "https://img.example/tt.png" } },
  });
  await expect(fetchAccountIdentity("tiktok", TOKEN)).resolves.toEqual({
    externalId: "tt-1", displayName: "Studio", username: "studio", avatarUrl: "https://img.example/tt.png",
  });
  expectBearer(fetchFn, "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username,avatar_url");
});

it("fails with a generic error when the network refuses or has no account id", async () => {
  stubFetch({ error: { message: TOKEN } }, 401);
  const refused = await fetchAccountIdentity("x", TOKEN).catch((error: Error) => error);
  expect((refused as Error).message).toBe("Could not read the connected account from the network. Try again.");
  expect((refused as Error).message).not.toContain(TOKEN);

  stubFetch({ data: { name: "No id" } });
  await expect(fetchAccountIdentity("x", TOKEN)).rejects.toThrow("Could not read the connected account from the network. Try again.");
});

it("fails with a generic error when a Meta Page has no Page token", async () => {
  stubFetch({ data: [{ id: "page-1", name: "My page" }] });
  await expect(fetchAccountIdentity("facebook", TOKEN))
    .rejects.toThrow("Could not read the connected account from the network. Try again.");
});

it("fails with the same generic error when the network is unreachable", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error(TOKEN)));
  const error = await fetchAccountIdentity("linkedin", TOKEN).catch((e: Error) => e);
  expect((error as Error).message).toBe("Could not read the connected account from the network. Try again.");
});
