import { describe, expect, it } from "vitest";
import { proxyAppliesTo } from "@/lib/robots/proxy";

describe("proxy só nos tribunais que exigem", () => {
  it("sem lista, vale para todos", () => {
    expect(proxyAppliesTo("trt15-1g", undefined)).toBe(true);
    expect(proxyAppliesTo("trt15-1g", " ")).toBe(true);
  });
  it("com lista, só os listados (sem diferenciar maiúsculas e espaços)", () => {
    expect(proxyAppliesTo("trt2-1g", "trt2-1g, TRT15-1G")).toBe(true);
    expect(proxyAppliesTo("trt15-1g", "trt2-1g, TRT15-1G")).toBe(true);
    expect(proxyAppliesTo("trt3-1g", "trt2-1g,trt15-1g")).toBe(false);
    expect(proxyAppliesTo(undefined, "trt2-1g")).toBe(false);
  });
});
