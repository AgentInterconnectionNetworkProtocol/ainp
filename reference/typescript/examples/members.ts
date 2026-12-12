/**
 * Fictional members for the demo. Any resemblance to real people is coincidental.
 * The phone numbers are fake and exist only to show that they never leave the platform.
 */
import type { DemoMember } from './demo-platform.ts';

export const duxingluMembers: DemoMember[] = [
  {
    id: 'dx-u1',
    discoverable: true,
    card: {
      displayName: '阿青',
      headline: '独立开发者 · 小程序与 H5',
      bio: '一人公司，做过 20+ 个微信小程序。合作请加我 13812345678',
      roles: ['opc', 'developer'],
      tags: ['小程序', '前端', 'uniapp', '活动报名'],
      canOffer: '微信小程序开发、活动报名与签到系统、支付接入，两周交付',
      seeking: '稳定的外包客户与产品合伙人',
      location: { city: '杭州', country: 'CN' },
    },
    private: { phone: '13812345678', wechat: 'aqing_dev' },
    inDirectory: true,
  },
  {
    id: 'dx-u2',
    discoverable: true,
    card: {
      displayName: 'Mia',
      headline: 'Product designer, ex-big-tech',
      roles: ['opc', 'designer'],
      tags: ['设计', 'UI', '品牌'],
      canOffer: 'UI/UX 设计、品牌视觉、小程序界面设计',
      seeking: '早期团队的设计合作',
      location: { city: '上海', country: 'CN', remote: true },
    },
    inDirectory: true,
  },
  {
    id: 'dx-u3',
    discoverable: true,
    card: {
      displayName: '周舟',
      headline: 'AI 写作工具创始人，种子轮融资中',
      roles: ['founder', 'opc'],
      tags: ['AI', 'SaaS', '融资'],
      canOffer: 'AI 写作 SaaS 的渠道合作与内测名额',
      seeking: '天使投资人、种子轮融资',
      location: { city: '北京', country: 'CN' },
    },
  },
  {
    id: 'dx-u4',
    card: {
      displayName: '老K',
      headline: '后端 / 数据工程，接兼职',
      roles: ['developer'],
      tags: ['后端', 'Node.js', '数据库'],
      canOffer: 'Node.js 后端、数据库设计、报名系统后端与支付对接',
      location: { city: '成都', country: 'CN', remote: true },
    },
    discoverable: true,
  },
  {
    id: 'dx-u5',
    card: {
      displayName: '小满',
      headline: '社群运营',
      roles: ['community'],
      tags: ['社群', '活动'],
      canOffer: '线下活动策划、社群冷启动',
    },
    discoverable: false, // opted out of cross-network matching
  },
];

export const lianlianMembers: DemoMember[] = [
  {
    id: 'll-a1',
    discoverable: true,
    card: {
      displayName: '林一',
      headline: 'OPC 社区主理人',
      roles: ['community', 'founder'],
      tags: ['OPC', '社区', '活动'],
      canOffer: 'OPC 社区资源、线下活动场地',
      seeking: '给社区做一个活动报名小程序',
      location: { city: '杭州', country: 'CN' },
    },
  },
  {
    id: 'll-a2',
    discoverable: true,
    card: {
      displayName: '陈总',
      headline: '天使投资人，关注 AI 应用与一人公司',
      roles: ['investor'],
      tags: ['天使投资', 'AI', 'SaaS', '种子轮'],
      canOffer: '天使轮 / 种子轮投资，50–200 万，投后资源对接',
      seeking: 'AI 应用方向的早期项目',
      location: { city: '北京', country: 'CN' },
    },
    inDirectory: true,
  },
  {
    id: 'll-a3',
    discoverable: true,
    card: {
      displayName: 'Sophie',
      headline: 'Early-stage VC scout',
      roles: ['investor'],
      tags: ['VC', 'seed', 'AI'],
      canOffer: 'Seed investment intros, pitch deck review',
      location: { country: 'SG', remote: true },
    },
    inDirectory: true,
  },
  {
    id: 'll-a4',
    discoverable: true,
    card: {
      displayName: '王工',
      headline: '全栈工程师',
      roles: ['developer'],
      tags: ['全栈', 'React', '小程序'],
      canOffer: 'React / 小程序全栈开发',
    },
  },
];

export const opcCircleMembers: DemoMember[] = [
  {
    id: 'oc-1',
    discoverable: true,
    card: {
      displayName: '路人甲',
      headline: '自由职业',
      roles: ['opc', 'developer'],
      tags: ['小程序'],
      canOffer: '小程序开发',
    },
  },
];
