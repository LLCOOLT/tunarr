import { setCurrentChannelProgramming } from '@/store/channelEditor/actions';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { restoreChannelListLineupMutation } from '../generated/@tanstack/react-query.gen.ts';
import { invalidateTaggedQueries } from '../helpers/queryUtil.ts';
import { channelProgrammingQuery } from './useChannelLineup.ts';

/**
 * Puts back the program list Tunarr converted into a TV-style schedule, then
 * reloads the restored list into the channel editor.
 */
export const useRestoreChannelListLineup = (
  opts?: ReturnType<typeof restoreChannelListLineupMutation>,
) => {
  const queryClient = useQueryClient();
  return useMutation({
    ...restoreChannelListLineupMutation(),
    onSuccess: async (data, variables, ...rest) => {
      await queryClient.invalidateQueries({
        predicate: invalidateTaggedQueries('Channels'),
      });

      const programming = await queryClient.fetchQuery(
        channelProgrammingQuery(variables.path.id),
      );
      setCurrentChannelProgramming(programming, false);

      if (opts?.onSuccess) {
        await opts.onSuccess(data, variables, ...rest);
      }
    },
    onError: opts?.onError,
  });
};
