// Deployment groups: ?q filters, /groups/new opens the create dialog, /groups/:name is the detail, /groups/:name/edit its edit dialog
import { useMemo } from 'react';
import { Badge } from '@hx/ui/ui/badge';
import { Input } from '@hx/ui/ui/input';
import { Plus, Search } from 'lucide-react';
import { useGroupsWithDecl } from '../../data/hooks';
import { groupHref, href } from '../../route';
import { navigate, useQuery } from '../../router';
import { EmptyState, LinkButton, Loading, MetaList, PageHeader, Section } from '../../ui/kit';
import { GroupActions, GroupConfirm } from './GroupActions';
import { GroupCard, groupState } from './GroupCard';
import { GroupForm } from './GroupForm';
import { GroupMembers } from './GroupMembers';

export function GroupsPage({ creating }: { creating: boolean }) {
  const { groups, services, loading } = useGroupsWithDecl();
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const shown = useMemo(
    () =>
      groups.filter(
        (g) =>
          !q ||
          g.name.toLowerCase().includes(q) ||
          (g.title ?? '').toLowerCase().includes(q) ||
          (g.description ?? '').toLowerCase().includes(q) ||
          g.members.some((m) => m.toLowerCase().includes(q)),
      ),
    [groups, q],
  );
  return (
    <>
      <PageHeader
        title="部署"
        description="服务组: 按顺序一键启动 / 反序关闭; 开机自启在「自启动」页设置"
        actions={
          <LinkButton to={href({ page: 'group-new' })} size="sm">
            <Plus /> 新建服务组
          </LinkButton>
        }
      >
        <Input size="sm" className="w-60" leading={<Search />} value={query.get('q') ?? ''} onChange={(e) => setQuery({ q: e.target.value }, { replace: true })} placeholder="组名 / 标题 / 成员" />
      </PageHeader>
      {loading ? (
        <Loading />
      ) : shown.length === 0 ? (
        <EmptyState
          title={groups.length === 0 ? '还没有服务组' : '没有匹配的服务组'}
          description={groups.length === 0 ? '把要一起起停的服务 (比如前端 + 后端) 编成一组' : '换个关键词'}
          action={<LinkButton to={href({ page: 'group-new' })} size="sm">新建服务组</LinkButton>}
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3">
          {shown.map((g) => (
            <GroupCard key={g.name} group={g} />
          ))}
        </div>
      )}
      {creating && <GroupForm group={null} services={services} onClose={(saved) => navigate(saved ? groupHref(saved) : href({ page: 'groups' }))} />}
      <GroupConfirm />
    </>
  );
}

export function GroupDetail({ name, editing }: { name: string; editing: boolean }) {
  const { groups, services, loading, declLoaded } = useGroupsWithDecl();
  const group = groups.find((g) => g.name === name);
  if (loading) return <Loading rows={2} />;
  if (!group) {
    return <EmptyState title={`没有名为 ${name} 的服务组`} action={<LinkButton to={href({ page: 'groups' })} size="sm" variant="outline">返回部署</LinkButton>} />;
  }
  const st = groupState(group);
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {group.title || group.name}
            <Badge variant="outline" dot={st.dot}>
              {st.text}
            </Badge>
          </span>
        }
        description={group.description}
        actions={<GroupActions group={group} />}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section title="成员" description="顺序 = 启动顺序">
          <GroupMembers members={group.membersView} />
        </Section>
        <Section title="编排">
          <MetaList
            rows={[
              ['组名', <span className="font-mono">{group.name}</span>],
              ['在线', `${group.onlineCount}/${group.total}`],
              [
                '开机自启',
                <span className="flex items-center gap-2">
                  {group.autostart ? '已开启' : '未开启'}
                  <LinkButton to={href({ page: 'autostart', tab: 'plan' })} size="xs" variant="ghost">
                    设置
                  </LinkButton>
                </span>,
              ],
              ['来源', group.source ?? '—'],
            ]}
          />
        </Section>
      </div>
      {editing && !declLoaded && <Loading rows={1} />}
      {editing && declLoaded && <GroupForm group={group} services={services} onClose={() => navigate(groupHref(group.name))} />}
      <GroupConfirm />
    </>
  );
}
