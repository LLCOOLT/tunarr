import { CopyCableChannelPage } from '@/pages/channels/CopyCableChannelPage';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/channels_/copy-cable')({
  component: () => <CopyCableChannelPage />,
});
