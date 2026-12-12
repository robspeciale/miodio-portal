// /team/content: opens the first Content tab (the toolkit).
import { redirect } from "next/navigation";

export default function ContentPage() {
  redirect("/team/content/toolkit");
}
