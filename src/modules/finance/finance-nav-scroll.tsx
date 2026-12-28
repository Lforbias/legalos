"use client";

import * as React from "react";

/** No celular a barra de abas rola de lado: leva a aba aberta para dentro da vista. */
export function ScrollToCurrentTab() {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    const nav = ref.current?.parentElement;
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && current) nav.scrollLeft = current.offsetLeft - nav.offsetLeft - (nav.clientWidth - current.clientWidth) / 2;
  }, []);
  return <span ref={ref} className="hidden" aria-hidden />;
}
