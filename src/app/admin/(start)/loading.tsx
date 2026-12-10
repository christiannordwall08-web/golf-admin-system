import { LoadingState } from "@/components/ui/loading-state";

// Laddningsvy för adminstartsidan. Ligger under layouten (som gör auth-kontrollen), aldrig bredvid den: se CLAUDE.md.
export default function Loading() {
  return <LoadingState label="Hämtar översikten…" />;
}
