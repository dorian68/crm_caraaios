import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocked.lookup }));
vi.mock("node:https", () => ({ request: mocked.request }));
vi.mock("node:http", () => ({ request: mocked.request }));
import { decodePublicText, fetchPublicResource, publicWebsiteUrl } from "./prospect-web-network";

beforeEach(() => { mocked.lookup.mockReset(); mocked.request.mockReset(); });
describe("public research HTTP transport", () => {
  it("rejects private and rebound destinations before any socket is opened", async () => {
    for (const value of ["http://127.0.0.1/", "http://2130706433/", "file:///C:/secret", "https://token@public.example/", "https://public.example:8443/", "https://localhost/"]) expect(() => publicWebsiteUrl(value)).toThrow();
    mocked.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "10.1.2.3", family: 4 }]);
    await expect(fetchPublicResource("https://safe-name.example/")).rejects.toThrow(/privée|réservée/);
    expect(mocked.request).not.toHaveBeenCalled();
  });

  it("decodes published French text using its declared encoding", () => {
    const body = Buffer.from([0x53, 0x6f, 0x63, 0x69, 0xe9, 0x74, 0xe9]);
    expect(decodePublicText({ url: "https://safe-name.example/", body, status: 200, contentType: "text/html; charset=iso-8859-1", headers: {} })).toBe("Société");
  });

  it("pins the validated address and decodes gzip while bounding decompressed output", async () => {
    mocked.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    let html = "<h1>SIMULATION public company</h1>";
    mocked.request.mockImplementation((_url, options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      request.destroy = () => {};
      request.end = () => {
        options.lookup("ignored", {}, (error: unknown, address: string) => { expect(error).toBeNull(); expect(address).toBe("8.8.8.8"); });
        const response = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
        response.statusCode = 200; response.headers = { "content-type": "text/html", "content-encoding": "gzip" };
        callback(response); queueMicrotask(() => response.end(gzipSync(html)));
      };
      return request;
    });
    const response = await fetchPublicResource("https://safe-name.example/");
    expect(response.body.toString()).toBe(html);
    html = "x".repeat(100_000);
    await expect(fetchPublicResource("https://safe-name.example/", { maxBytes: 1024 })).rejects.toThrow(/volumineuse/);
  });

  it("revalidates destinations and robots hooks after a redirect", async () => {
    mocked.lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }]).mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
    mocked.request.mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      request.destroy = () => {};
      request.end = () => { const response = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> }; response.statusCode = 302; response.headers = { location: "https://another-name.example/metadata" }; callback(response); response.end(); };
      return request;
    });
    const beforeRequest = vi.fn(async () => {});
    await expect(fetchPublicResource("https://safe-name.example/", { beforeRequest })).rejects.toThrow(/privée|réservée/);
    expect(beforeRequest).toHaveBeenCalledTimes(2);
    expect(mocked.request).toHaveBeenCalledTimes(1);
  });
});
