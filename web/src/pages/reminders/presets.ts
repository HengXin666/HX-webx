// Quick-start reminders offered on an empty list; /reminders/new?preset=<key> opens the form prefilled
import type { ReminderInput } from '../../types';

export const PRESETS: Record<string, { label: string; hint: string; input: ReminderInput }> = {
  water: {
    label: '喝水',
    hint: '每 40 分钟',
    input: { name: '喝水提醒', intervalMinutes: 40, title: '该喝水啦～', body: '主人，再不喝水皮肤会变差的哦！现在去接一杯吧～', sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/complete.oga' } },
  },
  move: {
    label: '起来动动',
    hint: '每 60 分钟',
    input: { name: '久坐提醒', intervalMinutes: 60, title: '站起来伸个懒腰嘛', body: '已经坐了一小时了哦。转转肩膀，看看远处，我等你回来～', sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/message-new-instant.oga' } },
  },
  eyes: {
    label: '护眼',
    hint: '每 30 分钟',
    input: { name: '护眼提醒', intervalMinutes: 30, title: '让眼睛休息一下', body: '看向 6 米外的地方 20 秒。屏幕不会跑掉的啦。', sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/bell.oga' } },
  },
  sleep: {
    label: '睡觉',
    hint: '每 90 分钟',
    input: { name: '作息提醒', intervalMinutes: 90, title: '已经很晚了哦', body: '再不睡明天又要靠咖啡续命了…去洗漱好不好？', sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga' } },
  },
};
