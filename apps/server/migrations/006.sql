-- One verified WeChat issuer. Quarantine ambiguous pre-existing issuers rather than merging people.
create table wechat_issuer(singleton boolean primary key default true check(singleton), app text not null);
insert into wechat_issuer(app)
select case when count(distinct split_part(wechat,':',1))=1 then min(split_part(wechat,':',1)) else '' end
from people where wechat is not null having count(*)>0;
