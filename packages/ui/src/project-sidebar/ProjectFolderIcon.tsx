import { Folder, FolderOpen, Folders, type LucideProps } from "lucide-react";

// 图标只表达目录数量与开/合两态；未传入 expanded 的既有调用点保持原逻辑。
export function ProjectFolderIcon({
  rootCount,
  expanded = false,
  ...props
}: LucideProps & { rootCount: number; expanded?: boolean }) {
  if (expanded) {
    return <FolderOpen {...props} />;
  }
  const Icon = rootCount > 1 ? Folders : Folder;
  return <Icon {...props} />;
}
