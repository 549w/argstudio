create table task_reviewers(task text references tasks, actor text references people, primary key(task,actor));
insert into task_reviewers select id,owner_id from tasks where creator_reviews;
