import { DshResourcesView } from './dsh-resources/DshResourcesView';
import { useDshResources } from './dsh-resources/useDshResources';

interface DshResourcesPageProps {
  onBack: () => void;
  backLabel: string;
}

/** 页面容器只接线；任务状态、订阅与操作均在 useDshResources。 */
export default function DshResourcesPage({ onBack, backLabel }: DshResourcesPageProps) {
  const controller = useDshResources();
  return <DshResourcesView controller={controller} onBack={onBack} backLabel={backLabel} />;
}
