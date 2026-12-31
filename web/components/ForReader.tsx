import type { ReactNode } from "react";
import { DrawnFor } from "@/components/SignOutButton";
import { currentReader } from "@/lib/auth";
import { configOrError } from "@/lib/config";
import { whose } from "@/lib/page-memory";

/**
 * A page that also says whom it is drawn for. Every page.tsx is wrapped in it but the sign-in page, whose form says that
 * nobody is signed in (tests/unit/page-memory.test.tsx reads the files): the layout can't say it for them, because it
 * is not drawn again from one page to the next.
 */
export function forReader<P extends unknown[]>(Page: (...props: P) => ReactNode | Promise<ReactNode>) {
  return async function PageForReader(...props: P) {
    const page = await Page(...props);
    if ("error" in configOrError()) return page;
    return <>{page}<DrawnFor who={whose(await currentReader())} /></>;
  };
}
