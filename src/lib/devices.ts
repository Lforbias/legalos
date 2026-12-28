/** Nome legível de um aparelho a partir do texto do navegador ("Chrome no Mac"). */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser =
    /Edg(A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : null;
  // iPhone/iPad antes de Mac: o texto deles também contém "Mac OS X"
  const system =
    /iPhone|iPod/.test(ua) ? "no iPhone"
    : /iPad/.test(ua) ? "no iPad"
    : /Android/.test(ua) ? "no Android"
    : /Windows/.test(ua) ? "no Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "no Mac"
    : /CrOS/.test(ua) ? "no Chromebook"
    : /Linux/.test(ua) ? "no Linux"
    : null;
  if (browser && system) return `${browser} ${system}`;
  if (browser) return browser;
  if (system) return `Navegador ${system}`;
  return "Dispositivo desconhecido";
}

/** Endereço de rede para a lista de sessões; o endereço local vira "este computador". */
export function ipLabel(ip: string | null | undefined): string {
  if (!ip) return "endereço desconhecido";
  return ip === "::1" || /^(::ffff:)?127\./.test(ip) ? "este computador" : `IP ${ip}`;
}
