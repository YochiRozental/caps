-- פנייה על הרשמה טלפונית שנכשלה בגלל כפילות: הקלטת שם המשפחה (הפרטי ב-recordingPath) והחשבונות התואמים
ALTER TABLE "LineInquiry" ADD COLUMN "secondRecordingPath" TEXT,
ADD COLUMN "phoneMatchUserId" TEXT,
ADD COLUMN "idMatchUserId" TEXT;
