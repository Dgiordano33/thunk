import { WorkPage } from "@/components/efforts/page";
export default function Page({
  params,
}: PageProps<"/inbox/efforts/[[...path]]">) {
  return <WorkPage params={params} relays={false} />;
}
