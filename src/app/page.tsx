import { go } from "@/lib/slot-server";

export default async function Home() {
  await go("/today");
}
