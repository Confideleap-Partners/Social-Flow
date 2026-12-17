'use client';

import { FC, useCallback, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useRouter } from 'next/navigation';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useCalendar } from '@gitroom/frontend/components/launches/calendar.context';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { MediaBox } from '@gitroom/frontend/components/media/media.component';
import { AddEditModal } from '@gitroom/frontend/components/new-launch/add.edit.modal';
import { Button } from '@gitroom/react/form/button';
import clsx from 'clsx';

type Media = { id: string; path: string };

const CaptionGeneratorPopup: FC = () => {
  const { integrations, reloadCalendarView } = useCalendar();
  const modal = useModals();
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const [prompt, setPrompt] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [media, setMedia] = useState<Record<string, Media[]>>({});
  const [loading, setLoading] = useState(false);
  const available = useMemo(
    () => integrations.filter((item) => !item.disabled && !item.inBetweenSteps),
    [integrations]
  );

  const toggleChannel = useCallback((id: string) => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
    );
  }, []);

  const pickMedia = useCallback(
    (integrationId: string) => {
      modal.openModal({
        title: t('select_images', 'Select images'),
        size: 'xl',
        classNames: { modal: 'text-textColor h-[80vh]' },
        children: (
          <MediaBox
            type="image"
            closeModal={() => modal.closeCurrent()}
            setMedia={(selectedMedia) =>
              setMedia((current) => ({
                ...current,
                [integrationId]: selectedMedia,
              }))
            }
          />
        ),
      });
    },
    [modal, t]
  );

  const generate = useCallback(async () => {
    if (!selected.length || !prompt.trim()) return;
    setLoading(true);
    try {
      const channels = selected
        .map((id) => integrations.find((integration) => integration.id === id))
        .filter(Boolean)
        .map((integration: any) => ({
          id: integration.id,
          identifier: integration.identifier,
          additionalSettings: integration.additionalSettings,
          media: (media[integration.id] || []).map(({ id }) => ({ id })),
        }));
      const response = await fetch('/posts/generator/captions', {
        method: 'POST',
        body: JSON.stringify({ prompt: prompt.trim(), channels }),
      });
      if (!response.ok) throw new Error();
      const captions = await response.json();
      if (!captions?.length) throw new Error();
      const date = (await (await fetch('/posts/find-slot')).json()).date;
      modal.openModal({
        id: 'add-edit-modal',
        closeOnClickOutside: false,
        removeLayout: true,
        closeOnEscape: false,
        withCloseButton: false,
        askClose: true,
        fullScreen: true,
        classNames: { modal: 'w-[100%] max-w-[1400px] text-textColor' },
        children: (
          <AddEditModal
            allIntegrations={integrations.map((item) => ({ ...item }))}
            integrations={integrations}
            selectedChannels={selected}
            channelValues={captions.map((caption: any) => ({
              integrationId: caption.integrationId,
              content: caption.content,
              media: media[caption.integrationId] || [],
            }))}
            mutate={reloadCalendarView}
            date={dayjs.utc(date).local()}
            reopenModal={() => ({})}
          />
        ),
        size: '80%',
      });
    } catch {
      toaster.show(
        t('generation_failed', 'Failed to generate captions, please try again.'),
        'warning'
      );
    } finally {
      setLoading(false);
    }
  }, [selected, prompt, integrations, media, fetch, modal, reloadCalendarView, toaster, t]);

  return (
    <div className={clsx('flex flex-col gap-[18px]', loading && 'pointer-events-none opacity-75')}>
      <div>
        <div className="mb-[8px] text-[14px] font-[600]">{t('select_channels', 'Select channels')}</div>
        <div className="flex flex-col gap-[8px] max-h-[280px] overflow-y-auto">
          {available.map((integration) => {
            const checked = selected.includes(integration.id);
            const selectedMedia = media[integration.id] || [];
            return (
              <div key={integration.id} className="rounded-[8px] border border-newBorder p-[12px]">
                <label className="flex gap-[10px] items-center cursor-pointer">
                  <input type="checkbox" checked={checked} onChange={() => toggleChannel(integration.id)} />
                  <img src={integration.picture || '/no-picture.jpg'} alt="" className="w-[32px] h-[32px] rounded-full" />
                  <div className="flex-1 text-[14px]">{integration.name}</div>
                  <div className="text-[12px] opacity-60">{integration.identifier}</div>
                </label>
                {checked && (
                  <div className="mt-[10px] ms-[26px] flex items-center gap-[10px]">
                    <button type="button" onClick={() => pickMedia(integration.id)} className="text-[13px] text-[#8b65ff]">
                      {selectedMedia.length
                        ? t('images_selected', '{{count}} image(s) selected').replace('{{count}}', String(selectedMedia.length))
                        : t('select_images_optional', 'Select images (optional)')}
                    </button>
                    {selectedMedia.length > 0 && <button type="button" onClick={() => setMedia((current) => ({ ...current, [integration.id]: [] }))} className="text-[12px] opacity-60">{t('clear', 'Clear')}</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <label className="flex flex-col gap-[8px] text-[14px] font-[600]">
        {t('caption_prompt', 'What should the captions say?')}
        <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder={t('caption_prompt_placeholder', 'Describe the message, tone, call to action, or campaign...')} className="min-h-[120px] resize-y rounded-[8px] bg-newBgColorInner border border-newBorder p-[12px] text-[14px] font-normal outline-none" />
      </label>
      <div className="flex justify-end">
        <Button type="button" onClick={generate} disabled={!selected.length || !prompt.trim()} loading={loading}>{t('write_captions', 'Write captions')}</Button>
      </div>
    </div>
  );
};

export const CaptionGeneratorComponent = () => {
  const user = useUser();
  const router = useRouter();
  const modal = useModals();
  const t = useT();
  const open = useCallback(async () => {
    if (!user?.tier?.ai) {
      if (await deleteDialog(t('upgrade_required', 'You need to upgrade to use this feature'), t('move_to_billing', 'Move to billing'), t('payment_required', 'Payment Required'))) router.push('/billing');
      return;
    }
    modal.openModal({ title: t('write_captions', 'Write captions'), size: 'xl', classNames: { modal: 'text-textColor' }, children: <CaptionGeneratorPopup /> });
  }, [user, router, modal, t]);
  return <button onClick={open} className="h-[44px] flex-1 group-[.sidebar]:w-[44px] bg-ai justify-center items-center flex rounded-[8px] cursor-pointer text-white text-[14px] px-[12px] group-[.sidebar]:px-0"><span className="group-[.sidebar]:hidden">{t('write_captions', 'Write captions')}</span><span className="hidden group-[.sidebar]:block">✦</span></button>;
};
