const { PrismaClient, Role } = require('@prisma/client');
const db = new PrismaClient();
async function provision([action, target, subject, value, ...extra]) {
  if (!target?.trim() || !subject?.trim() || extra.length) throw Error('Provide target, subject and currency or role');
  if (action === 'create' && /^[A-Z]{3}$/.test(value ?? '')) {
    return db.organisation.create({
      data: {name:target.trim(),currency:value,memberships:{create:{subject,role:Role.ADMIN}}},
      select:{id:true}
    });
  }
  if (action === 'add' && Object.values(Role).includes(value)) {
    return db.membership.create({data:{organisationId:target,subject,role:value},select:{organisationId:true,role:true}});
  }
  throw Error('Expected create NAME SUBJECT CURRENCY or add ORG_ID SUBJECT ROLE');
}
provision(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result))).catch(err=>{
  console.error(err.code || err.message);
  process.exitCode=1;
}).finally(()=>db.$disconnect());
