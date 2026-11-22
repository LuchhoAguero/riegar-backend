const validOwnerId = value => Number.isInteger(value) && value > 0 && value <= 4294967295;

function validPilotUserIds(ids) {
  return Array.isArray(ids) && ids.length === 2 && validOwnerId(ids[0]) &&
    validOwnerId(ids[1]) && ids[0] !== ids[1];
}

module.exports = { validOwnerId, validPilotUserIds };
