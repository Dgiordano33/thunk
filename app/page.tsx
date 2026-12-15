import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PROJECTS_PATH } from "@/lib/routes";
import { effortPath } from "@/lib/efforts/types";

export default async function Root() {
  const home = (await cookies()).get("thunk.start")?.value;
  redirect(home === "efforts" ? effortPath : PROJECTS_PATH);
}
