import { WorkPage } from "@/components/efforts/page";
export default function Page({
  params,
}: PageProps<"/inbox/relays/[[...path]]">) {
  return <WorkPage params={params} relays={true} />;
}
